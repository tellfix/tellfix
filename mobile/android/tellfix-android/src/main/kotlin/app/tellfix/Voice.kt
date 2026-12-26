package app.tellfix

import android.Manifest.permission.RECORD_AUDIO
import android.app.Activity
import android.content.pm.PackageManager
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.Looper
import java.io.File

// A framework Fragment receives the result without requiring FragmentActivity
// or taking over the host's onRequestPermissionsResult.
/** Framework entry point for restoring a pending permission request. */
@Suppress("DEPRECATION")
class MicPermission : android.app.Fragment() {
    internal var complete: ((Boolean) -> Unit)? = null
    @Suppress("OVERRIDE_DEPRECATION")
    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        complete?.invoke(results.firstOrNull() == PackageManager.PERMISSION_GRANTED)
        complete = null
        fragmentManager?.beginTransaction()?.remove(this)?.commitAllowingStateLoss()
    }
}

internal fun Activity.declaresMicrophone() =
    packageManager.packageInfoCompat(packageName, PackageManager.GET_PERMISSIONS)
        .requestedPermissions?.contains(RECORD_AUDIO) == true

internal class Voice(private val host: Activity, private val draft: Draft, private val update: (String?) -> Unit) {
    private val handler = Handler(Looper.getMainLooper())
    private val timeout = Runnable { stop() }
    private var recorder: MediaRecorder? = null
    private var permission: MicPermission? = null
    private var file: File? = null
    private var audio by draft::audio
    val busy get() = recorder != null || permission != null
    val label get() = when {
        permission != null -> "Waiting for permission…"
        recorder != null -> "Stop recording"
        audio != null -> "Remove voice note"
        else -> "Record voice note (up to 2 min)"
    }

    companion object {
        /** Deletes recordings left by a process that died. A live one is minutes old at most. */
        fun sweep(cache: File, now: Long = System.currentTimeMillis()) {
            cache.listFiles { file -> file.name.startsWith("tellfix-") && file.extension == "m4a" }.orEmpty()
                .filter { now - it.lastModified() > 600000 }.forEach { it.delete() }
        }
    }

    fun tap() {
        when {
            permission != null -> return
            recorder != null -> stop()
            audio != null -> {
                audio = null
                update(null)
            }
            host.checkSelfPermission(RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED -> start()
            else -> {
                val fragment = MicPermission()
                @Suppress("DEPRECATION")
                host.fragmentManager.beginTransaction().add(fragment, "app.tellfix.mic").commitNow()
                permission = fragment
                fragment.complete = {
                    permission = null
                    if (it) start() else update("Allow microphone access to record a voice note.")
                }
                @Suppress("DEPRECATION")
                fragment.requestPermissions(arrayOf(RECORD_AUDIO), 1)
                update(null)
            }
        }
    }

    private fun start() {
        try {
            val target = File.createTempFile("tellfix-", ".m4a", host.cacheDir)
            file = target
            val mic = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                MediaRecorder(host)
            } else {
                @Suppress("DEPRECATION")
                MediaRecorder()
            }
            recorder = mic
            mic.setAudioSource(MediaRecorder.AudioSource.MIC)
            mic.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            mic.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            mic.setAudioEncodingBitRate(64000)
            mic.setAudioSamplingRate(44100)
            mic.setOutputFile(target.absolutePath)
            mic.setMaxDuration(120000)
            mic.setMaxFileSize(AUDIO_LIMIT.toLong())
            mic.setOnInfoListener { source, what, _ ->
                if (source === recorder && (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED ||
                        what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_FILESIZE_REACHED)) stop()
            }
            mic.setOnErrorListener { _, _, _ ->
                cancel()
                update("Could not record a voice note.")
            }
            mic.prepare()
            mic.start()
            // Finish normally before the hard native cap even on a busy device.
            handler.postDelayed(timeout, 119500)
            update(null)
        } catch (_: Exception) {
            cancel()
            update("Could not start recording. Check microphone access.")
        }
    }

    private fun stop() {
        val mic = recorder ?: return
        try {
            mic.stop()
            val target = checkNotNull(file)
            check(target.length() in 1..AUDIO_LIMIT.toLong())
            audio = target.readBytes()
        } catch (_: Exception) {
            audio = null
        } finally {
            cancel()
        }
        update(if (audio == null) "Could not save the voice note. Try recording again." else null)
    }

    fun cancel() {
        handler.removeCallbacks(timeout)
        permission?.complete = null
        permission = null
        recorder?.release()
        recorder = null
        file?.delete()
        file = null
    }
}
