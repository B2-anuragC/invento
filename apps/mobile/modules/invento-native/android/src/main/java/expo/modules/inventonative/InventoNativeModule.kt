package expo.modules.inventonative

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import androidx.core.content.FileProvider
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream

private val WHATSAPP_PACKAGES = listOf("com.whatsapp", "com.whatsapp.w4b")

class InventoNativeModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val pdfLock = Any()

  override fun definition() = ModuleDefinition {
    Name("InventoNative")

    /** The WhatsApp apps installed: "com.whatsapp" and/or "com.whatsapp.w4b" (Business). */
    Function("whatsappApps") {
      WHATSAPP_PACKAGES.filter { installed(it) }
    }

    /**
     * Opens WhatsApp on the chat with `phone` (country code and digits) with the
     * file attached, ready to send. The file must be in the app's cache folder.
     */
    AsyncFunction("sendToWhatsApp") { fileUri: String, mimeType: String, phone: String, whatsappPackage: String, caption: String? ->
      if (whatsappPackage !in WHATSAPP_PACKAGES || !installed(whatsappPackage)) throw CodedException("ERR_NO_WHATSAPP", "WhatsApp is not installed.", null)
      val file = fileFrom(fileUri)
      val uri = FileProvider.getUriForFile(context, "${context.packageName}.InventoFileProvider", file)
      val intent = Intent(Intent.ACTION_SEND).apply {
        type = mimeType
        setPackage(whatsappPackage)
        putExtra(Intent.EXTRA_STREAM, uri)
        // Picks the chat directly instead of WhatsApp's contact list.
        putExtra("jid", "${phone.filter { it.isDigit() }}@s.whatsapp.net")
        if (!caption.isNullOrBlank()) putExtra(Intent.EXTRA_TEXT, caption)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      val activity = appContext.currentActivity
      try {
        if (activity != null) activity.startActivity(intent)
        else context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      } catch (error: ActivityNotFoundException) {
        throw CodedException("ERR_NO_WHATSAPP", "WhatsApp could not be opened.", error)
      }
      true
    }

    /**
     * Opens the file in another app on the phone (a PDF reader, Excel, a photo
     * editor), chosen from Android's "Open with" list. The other app may only
     * read the file. The file must be in the app's cache folder.
     */
    AsyncFunction("openWith") { fileUri: String, mimeType: String, title: String ->
      val file = fileFrom(fileUri)
      val uri = FileProvider.getUriForFile(context, "${context.packageName}.InventoFileProvider", file)
      val view = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, mimeType.ifBlank { "*/*" })
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      val chooser = Intent.createChooser(view, title).apply { addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION) }
      val activity = appContext.currentActivity
      try {
        if (activity != null) activity.startActivity(chooser)
        else context.startActivity(chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      } catch (error: ActivityNotFoundException) {
        throw CodedException("ERR_NO_APP", "No app on this phone can open this file.", error)
      }
      true
    }

    /** How many pages a PDF has. */
    AsyncFunction("pdfPageCount") { fileUri: String ->
      synchronized(pdfLock) { openPdf(fileUri) { renderer -> renderer.pageCount } }
    }

    /**
     * Draws one page (0-based) as a PNG `width` pixels wide on white and
     * returns its file:// address; pages already drawn are reused.
     */
    AsyncFunction("renderPdfPage") { fileUri: String, pageIndex: Int, width: Int ->
      val source = fileFrom(fileUri)
      val safeWidth = width.coerceIn(200, 2400)
      val dir = File(context.cacheDir, "invento-pdf").apply { mkdirs() }
      val out = File(dir, "${source.absolutePath.hashCode()}-${source.lastModified()}-$pageIndex-$safeWidth.png")
      if (!out.exists()) {
        synchronized(pdfLock) {
          openPdf(fileUri) { renderer ->
            if (pageIndex < 0 || pageIndex >= renderer.pageCount) throw CodedException("ERR_PDF_PAGE", "That page is not in this PDF.", null)
            renderer.openPage(pageIndex).use { page ->
              val height = (safeWidth.toFloat() * page.height / page.width).toInt().coerceAtLeast(1)
              val bitmap = Bitmap.createBitmap(safeWidth, height, Bitmap.Config.ARGB_8888)
              bitmap.eraseColor(Color.WHITE)
              page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
              FileOutputStream(out).use { stream -> bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream) }
              bitmap.recycle()
            }
          }
        }
      }
      Uri.fromFile(out).toString()
    }
  }

  private fun installed(packageName: String): Boolean = try {
    context.packageManager.getPackageInfo(packageName, 0)
    true
  } catch (_: PackageManager.NameNotFoundException) {
    false
  }

  private fun fileFrom(fileUri: String): File {
    val path = Uri.parse(fileUri).path ?: fileUri
    val file = File(path)
    if (!file.exists()) throw CodedException("ERR_FILE_MISSING", "The file is not on this phone.", null)
    return file
  }

  private fun <T> openPdf(fileUri: String, use: (PdfRenderer) -> T): T {
    val descriptor = ParcelFileDescriptor.open(fileFrom(fileUri), ParcelFileDescriptor.MODE_READ_ONLY)
    try {
      PdfRenderer(descriptor).use { renderer -> return use(renderer) }
    } catch (error: SecurityException) {
      throw CodedException("ERR_PDF_LOCKED", "This PDF is password protected.", error)
    } catch (error: java.io.IOException) {
      throw CodedException("ERR_PDF_READ", "This PDF could not be opened.", error)
    } finally {
      descriptor.close()
    }
  }
}
