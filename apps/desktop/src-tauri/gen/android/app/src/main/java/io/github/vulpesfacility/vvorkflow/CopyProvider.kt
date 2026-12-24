package io.github.vulpesfacility.vvorkflow

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import java.io.File

/** Only the private cache of remote copies has content URIs. */
class CopyProvider : FileProvider() {
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor? {
        if (mode != "r") throw SecurityException("File copies are read-only.")
        return super.openFile(uri, mode)
    }

    companion object {
        fun view(context: Context, path: String): Intent {
            val file = File(path).canonicalFile
            require(file.isFile)
            // FileProvider also checks the canonical path against copy_paths.xml.
            val uri = getUriForFile(context, context.packageName + ".copies", file)
            val mime = MimeTypeMap.getSingleton()
                .getMimeTypeFromExtension(file.extension.lowercase()) ?: "application/octet-stream"
            return Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, mime)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }
}
