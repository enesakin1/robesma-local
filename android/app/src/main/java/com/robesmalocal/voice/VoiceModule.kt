package com.robesmalocal.voice

import android.app.KeyguardManager
import android.content.ComponentName
import android.content.Intent
import android.content.DialogInterface
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.Locale

/**
 * Bridges Android's SpeechRecognizer and TextToSpeech to JavaScript.
 * Mirrors the Kotlin Robesma app: Google recogniser preferred with default
 * fallback, partial-transcript recovery on ERROR_NO_MATCH, and utterance
 * tracking so JS can keep TTS and the microphone mutually exclusive.
 */
class VoiceModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val mainHandler = Handler(Looper.getMainLooper())

    private var recognizer: SpeechRecognizer? = null
    private var pendingListen: Promise? = null
    private var lastPartial: String? = null
    private var partialAt = 0L
    private var lastRmsEmitAt = 0L
    private var lastRmsDb = 0f

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var pendingSpeakPromise: Promise? = null
    private var pendingSpeakId: String? = null
    private var queuedSpeak: Triple<String, String, Promise>? = null
    private var ttsSeq = 0
    private var ttsWatchdog: Runnable? = null

    override fun getName(): String = "RobesmaVoice"

    /** Device locale tag (e.g. "tr-TR"); I18nManager.localeIdentifier is unavailable in the new architecture. */
    @ReactMethod
    fun getDeviceLocale(promise: Promise) {
        val locales = reactContext.resources.configuration.locales
        promise.resolve(if (locales.isEmpty) "" else locales[0].toLanguageTag())
    }

    /** CSPRNG bytes as lowercase hex; feeds the JS secure-random pool. */
    @ReactMethod
    fun randomBytesHex(count: Double, promise: Promise) {
        val n = count.toInt().coerceIn(1, 65536)
        val bytes = ByteArray(n)
        java.security.SecureRandom().nextBytes(bytes)
        promise.resolve(bytes.joinToString("") { "%02x".format(it) })
    }

    @ReactMethod
    fun isDeviceSecure(promise: Promise) {
        val keyguard = reactContext.getSystemService(android.content.Context.KEYGUARD_SERVICE) as? KeyguardManager
        promise.resolve(keyguard?.isDeviceSecure == true)
    }

    /**
     * Prompts with the device's existing screen lock (PIN/pattern/password
     * or biometric, whichever the user set up). Used for the child lock so
     * no separate app PIN has to be remembered.
     */
    @ReactMethod
    fun promptDeviceUnlock(title: String, subtitle: String, promise: Promise) {
        if (Build.VERSION.SDK_INT < 28) {
            promise.reject("UNSUPPORTED", "Device credential prompt requires Android 9+")
            return
        }
        val activity = reactContext.currentActivity
        if (activity == null) {
            promise.reject("NO_ACTIVITY", "No foreground activity for the credential prompt")
            return
        }
        val executor = activity.mainExecutor
        val builder = BiometricPrompt.Builder(activity)
            .setTitle(title)
            .setSubtitle(subtitle)
        if (Build.VERSION.SDK_INT >= 30) {
            builder.setAllowedAuthenticators(
                android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_WEAK or android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL,
            )
        } else {
            @Suppress("DEPRECATION")
            builder.setDeviceCredentialAllowed(true)
                .setNegativeButton(
                    "Cancel",
                    executor,
                    DialogInterface.OnClickListener { _, _ ->
                        promise.reject("CANCELLED", "Unlock cancelled")
                    },
                )
        }
        val prompt = builder.build()
        prompt.authenticate(
            CancellationSignal(),
            executor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(
                    result: BiometricPrompt.AuthenticationResult?,
                ) {
                    promise.resolve(true)
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) {
                    promise.reject("AUTH_ERROR", errString?.toString() ?: "Unlock failed ($errorCode)")
                }
            },
        )
    }

    // Required by NativeEventEmitter on the JS side (no-op sinks).
    @ReactMethod
    fun addListener(eventName: String) = Unit

    @ReactMethod
    fun removeListeners(count: Int) = Unit

    private fun emit(event: String, params: WritableMap) {
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(event, params)
    }

    // ------------------------------------------------------------- recognition

    @ReactMethod
    fun startListening(locale: String, promise: Promise) {
        mainHandler.post {
            pendingListen?.reject("CANCELLED", "Previous listening session replaced")
            pendingListen = promise
            lastPartial = null
            partialAt = 0L

            if (!SpeechRecognizer.isRecognitionAvailable(reactContext)) {
                pendingListen = null
                promise.reject("UNAVAILABLE", "Speech recognition is not available on this phone")
                return@post
            }
            try {
                ensureRecognizer()
                recognizer?.startListening(buildIntent(locale))
            } catch (error: Exception) {
                pendingListen = null
                promise.reject("START_FAILED", error.message ?: "Could not start listening")
            }
        }
    }

    @ReactMethod
    fun stopListening() {
        mainHandler.post {
            recognizer?.cancel()
            recognizer?.destroy()
            recognizer = null
            pendingListen?.reject("CANCELLED", "Listening cancelled")
            pendingListen = null
        }
    }

    private fun buildIntent(locale: String): Intent =
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, reactContext.packageName)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 800L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1_200L)
            putExtra(
                RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS,
                1_200L,
            )
        }

    private fun ensureRecognizer() {
        if (recognizer != null) return
        val preferred = preferredComponent()
        recognizer = try {
            if (preferred != null) {
                SpeechRecognizer.createSpeechRecognizer(reactContext, preferred)
            } else {
                SpeechRecognizer.createSpeechRecognizer(reactContext)
            }
        } catch (error: Exception) {
            SpeechRecognizer.createSpeechRecognizer(reactContext)
        }
        recognizer?.setRecognitionListener(recognitionListener)
    }

    private fun preferredComponent(): ComponentName? {
        val services = try {
            reactContext.packageManager.queryIntentServices(
                Intent(android.speech.RecognitionService.SERVICE_INTERFACE),
                0,
            )
        } catch (error: Exception) {
            null
        }
        val google = services?.firstOrNull { info ->
            val pkg = info.serviceInfo.packageName
            pkg == "com.google.android.googlequicksearchbox" ||
                pkg == "com.google.android.voicesearch" ||
                info.serviceInfo.name.contains("GoogleRecognitionService", ignoreCase = true)
        }
        return google?.let { ComponentName(it.serviceInfo.packageName, it.serviceInfo.name) }
    }

    private val recognitionListener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) = Unit
        override fun onBeginningOfSpeech() {
            lastPartial = null
            partialAt = 0L
        }
        override fun onRmsChanged(rmsdB: Float) {
            val now = SystemClock.uptimeMillis()
            if (now - lastRmsEmitAt < 90L && kotlin.math.abs(rmsdB - lastRmsDb) < 1.5f) return
            lastRmsEmitAt = now
            lastRmsDb = rmsdB
            val params = Arguments.createMap()
            params.putDouble("db", rmsdB.toDouble())
            emit("RobesmaVoiceRms", params)
        }
        override fun onBufferReceived(buffer: ByteArray?) = Unit
        override fun onEndOfSpeech() = Unit

        override fun onPartialResults(partialResults: Bundle?) {
            val text = transcriptFrom(partialResults)
            if (text.isBlank()) return
            lastPartial = text
            partialAt = SystemClock.uptimeMillis()
            val params = Arguments.createMap()
            params.putString("text", text)
            emit("RobesmaVoicePartial", params)
        }

        override fun onResults(results: Bundle?) {
            val finalText = transcriptFrom(results)
            val partial = lastPartial.orEmpty()
            val transcript = when {
                finalText.length >= 2 -> finalText
                partial.length >= 2 -> partial
                else -> finalText
            }
            resolveListen(transcript)
        }

        override fun onError(error: Int) {
            val partial = lastPartial
                ?.takeIf { it.length >= 2 }
                ?.takeIf { SystemClock.uptimeMillis() - partialAt < PARTIAL_MAX_AGE_MS }
            if ((error == SpeechRecognizer.ERROR_NO_MATCH ||
                    error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) && partial != null
            ) {
                resolveListen(partial)
                return
            }
            val promise = pendingListen
            pendingListen = null
            promise?.reject(errorName(error), "Speech recognition error $error (${errorName(error)})")
        }

        override fun onEvent(eventType: Int, params: Bundle?) = Unit
    }

    private fun resolveListen(transcript: String) {
        val promise = pendingListen
        pendingListen = null
        if (transcript.length < 2) {
            promise?.reject("ERROR_NO_MATCH", "Nothing understood")
        } else {
            promise?.resolve(transcript)
        }
    }

    private fun transcriptFrom(bundle: Bundle?): String {
        val recognized = bundle
            ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
            ?.firstOrNull()
            ?.trim()
            .orEmpty()
        val unstable = bundle
            ?.getStringArrayList(UNSTABLE_TEXT)
            ?.firstOrNull()
            ?.trim()
            .orEmpty()
        val merged = when {
            recognized.isBlank() -> unstable
            unstable.isBlank() -> recognized
            recognized.endsWith(unstable, ignoreCase = true) -> recognized
            else -> "$recognized $unstable"
        }
        return merged.replace(Regex("\\s+"), " ").trim()
    }

    private fun errorName(error: Int): String = when (error) {
        SpeechRecognizer.ERROR_AUDIO -> "ERROR_AUDIO"
        SpeechRecognizer.ERROR_CLIENT -> "ERROR_CLIENT"
        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "ERROR_INSUFFICIENT_PERMISSIONS"
        SpeechRecognizer.ERROR_NETWORK -> "ERROR_NETWORK"
        SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "ERROR_NETWORK_TIMEOUT"
        SpeechRecognizer.ERROR_NO_MATCH -> "ERROR_NO_MATCH"
        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "ERROR_RECOGNIZER_BUSY"
        SpeechRecognizer.ERROR_SERVER -> "ERROR_SERVER"
        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "ERROR_SPEECH_TIMEOUT"
        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED -> "ERROR_LANGUAGE_NOT_SUPPORTED"
        SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "ERROR_LANGUAGE_UNAVAILABLE"
        else -> "ERROR_$error"
    }

    // --------------------------------------------------------------------- TTS

    @ReactMethod
    fun speak(text: String, locale: String, promise: Promise) {
        val engine = tts
        if (engine == null) {
            queuedSpeak = Triple(text, locale, promise)
            initTts()
            return
        }
        if (!ttsReady) {
            queuedSpeak = Triple(text, locale, promise)
            return
        }
        doSpeak(engine, text, locale, promise)
    }

    @ReactMethod
    fun stopSpeaking() {
        mainHandler.post {
            tts?.stop()
            failPendingSpeak("INTERRUPTED", "Speech interrupted")
        }
    }

    private fun initTts() {
        if (tts != null) return
        tts = TextToSpeech(reactContext) { status ->
            mainHandler.post {
                if (status != TextToSpeech.SUCCESS) {
                    failPendingSpeak("TTS_INIT_FAILED", "Text-to-speech could not start")
                    queuedSpeak?.let { (_, _, promise) ->
                        promise.reject("TTS_INIT_FAILED", "Text-to-speech could not start")
                    }
                    queuedSpeak = null
                    return@post
                }
                ttsReady = true
                queuedSpeak?.let { (text, locale, promise) ->
                    queuedSpeak = null
                    doSpeak(tts!!, text, locale, promise)
                }
            }
        }
        tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) = Unit

            override fun onDone(utteranceId: String?) {
                mainHandler.post { completePendingSpeak(utteranceId) }
            }

            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) {
                mainHandler.post {
                    failPendingSpeak("TTS_ERROR", "Text-to-speech failed")
                }
            }

            override fun onError(utteranceId: String?, errorCode: Int) {
                mainHandler.post {
                    failPendingSpeak("TTS_ERROR", "Text-to-speech failed ($errorCode)")
                }
            }
        })
    }

    private fun doSpeak(engine: TextToSpeech, text: String, locale: String, promise: Promise) {
        val result = engine.setLanguage(Locale.forLanguageTag(locale))
        if (result == TextToSpeech.LANG_MISSING_DATA ||
            result == TextToSpeech.LANG_NOT_SUPPORTED
        ) {
            promise.reject("TTS_LANGUAGE_MISSING", "Speech synthesis for this language is missing")
            return
        }
        val utteranceId = "robesma-${++ttsSeq}"
        pendingSpeakId = utteranceId
        pendingSpeakPromise = promise
        ttsWatchdog?.let(mainHandler::removeCallbacks)
        ttsWatchdog = Runnable {
            if (pendingSpeakId == utteranceId) {
                failPendingSpeak("TTS_TIMEOUT", "Text-to-speech timed out")
            }
        }.also { mainHandler.postDelayed(it, TTS_WATCHDOG_MS) }
        try {
            engine.setSpeechRate(0.95f)
        } catch (_: Exception) {
            // Rate is a nicety; never fail speech over it.
        }
        val speakResult = engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, utteranceId)
        if (speakResult != TextToSpeech.SUCCESS) {
            failPendingSpeak("TTS_ERROR", "Text-to-speech refused to speak")
        }
    }

    private fun completePendingSpeak(utteranceId: String?) {
        if (utteranceId == null || utteranceId != pendingSpeakId) return
        val promise = pendingSpeakPromise
        pendingSpeakPromise = null
        pendingSpeakId = null
        ttsWatchdog?.let(mainHandler::removeCallbacks)
        ttsWatchdog = null
        promise?.resolve(null)
    }

    private fun failPendingSpeak(code: String, message: String) {
        val promise = pendingSpeakPromise
        pendingSpeakPromise = null
        pendingSpeakId = null
        ttsWatchdog?.let(mainHandler::removeCallbacks)
        ttsWatchdog = null
        promise?.reject(code, message)
    }

    override fun invalidate() {
        recognizer?.destroy()
        recognizer = null
        tts?.stop()
        tts?.shutdown()
        tts = null
        super.invalidate()
    }

    private companion object {
        const val PARTIAL_MAX_AGE_MS = 15_000L
        const val TTS_WATCHDOG_MS = 15_000L
        const val UNSTABLE_TEXT = "android.speech.extra.UNSTABLE_TEXT"
    }
}
