package app.tellfix

import android.util.Log
import timber.log.Timber

/** Optional Timber 5 adapter. Plant it only when Timber is present. */
class TellfixTree : Timber.Tree() {
    override fun log(priority: Int, tag: String?, message: String, t: Throwable?) {
        if (priority >= Log.ERROR) Tellfix.log((tag?.let { "$it: " } ?: "") + message)
    }
}
