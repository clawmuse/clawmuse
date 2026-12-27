package sh.paseo.windowlayout

import android.content.Context
import android.graphics.Rect
import android.view.View
import androidx.annotation.Keep
import androidx.core.view.ViewCompat

/** Reserves only this view's bounds. The panel pan on its parent still owns the touch. */
@Keep // Expo resolves the view by class name and constructs it reflectively.
class GestureExclusionView(context: Context) : View(context) {
  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    ViewCompat.setSystemGestureExclusionRects(this, listOf(Rect(0, 0, w, h)))
  }
}
