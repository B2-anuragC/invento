package expo.modules.inventonative

import androidx.core.content.FileProvider

/** Its own provider class, so it never clashes with another library's FileProvider entry. */
class InventoFileProvider : FileProvider()
