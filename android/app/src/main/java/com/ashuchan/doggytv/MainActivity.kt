package com.ashuchan.doggytv
import expo.modules.splashscreen.SplashScreenManager

import android.content.Context
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.WindowManager
import android.view.accessibility.AccessibilityManager
import android.view.inputmethod.InputMethodManager

import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate
import com.facebook.react.modules.core.DeviceEventManagerModule

import expo.modules.ReactActivityDelegateWrapper
import com.ashuchan.jiotv.JioTVKeyBridge
import com.ashuchan.jiotv.SecureScreenHost

class MainActivity : ReactActivity(), SecureScreenHost {
  private var secureScreenOwners = 0

  override fun setSecureScreen(enabled: Boolean) {
    runOnUiThread {
      if (enabled) {
        secureScreenOwners += 1
      } else if (secureScreenOwners > 0) {
        secureScreenOwners -= 1
      }
      applySecureScreenFlag()
    }
  }

  override fun clearSecureScreen() {
    runOnUiThread {
      secureScreenOwners = 0
      applySecureScreenFlag()
    }
  }

  private fun applySecureScreenFlag() {
    if (secureScreenOwners > 0 && !BuildConfig.ALLOW_E2E_SCREENCAP) {
      window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    } else {
      window?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
  }

  override fun onDestroy() {
    secureScreenOwners = 0
    window?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    super.onDestroy()
  }
  override fun onCreate(savedInstanceState: Bundle?) {
    // @generated begin expo-splashscreen - expo prebuild (DO NOT MODIFY) sync-f3ff59a738c56c9a6119210cb55f0b613eb8b6af
    SplashScreenManager.registerOnActivity(this)
    // @generated end expo-splashscreen
    super.onCreate(null)
  }

  /**
   * Intercept TV remote / D-pad key events before any view handles them,
   * and bridge them to React Native JS via DeviceEventEmitter.
   *
   * Back is NOT intercepted here so it flows strictly once via BackHandler / Expo Router.
   * When an EditText is focused, DPAD_UP/DOWN hides the IME, parks focus on decorView
   * to prevent focus bounce-back, and emits the event into JS spatial navigation.
   */
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    // Yield to Android's native focus system when TalkBack / touch exploration is active
    // so assistive users can traverse controls without JS swallowing D-pad/Select events.
    val am = getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager
    if (am?.isTouchExplorationEnabled == true) {
      return super.dispatchKeyEvent(event)
    }

    val focusedView = currentFocus
    if (focusedView is android.widget.EditText) {
      val keyCode = event.keyCode
      if (keyCode == KeyEvent.KEYCODE_DPAD_UP || keyCode == KeyEvent.KEYCODE_DPAD_DOWN) {
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
          val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
          imm?.hideSoftInputFromWindow(focusedView.windowToken, 0)
          window?.decorView?.let { decor ->
            decor.isFocusable = true
            decor.isFocusableInTouchMode = true
            if (decor is android.view.ViewGroup) {
              val prev = decor.descendantFocusability
              decor.descendantFocusability = android.view.ViewGroup.FOCUS_BLOCK_DESCENDANTS
              try {
                focusedView.clearFocus()
                decor.requestFocus()
              } finally {
                decor.descendantFocusability = prev
              }
            } else {
              focusedView.clearFocus()
              decor.requestFocus()
            }
          } ?: focusedView.clearFocus()
          emitTVKeyEvent(if (keyCode == KeyEvent.KEYCODE_DPAD_UP) "up" else "down", keyCode)
        }
        return true
      }
      return super.dispatchKeyEvent(event)
    }

    val keyCode = event.keyCode
    val isDigitKey = keyCode in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9
    val isBackspaceKey = keyCode == KeyEvent.KEYCODE_DEL
    if ((isDigitKey || isBackspaceKey) && !JioTVKeyBridge.shouldClaimDigits()) {
      return super.dispatchKeyEvent(event)
    }

    val eventType = when (keyCode) {
      KeyEvent.KEYCODE_DPAD_UP -> "up"
      KeyEvent.KEYCODE_DPAD_DOWN -> "down"
      KeyEvent.KEYCODE_DPAD_LEFT -> "left"
      KeyEvent.KEYCODE_DPAD_RIGHT -> "right"
      KeyEvent.KEYCODE_DPAD_CENTER,
      KeyEvent.KEYCODE_ENTER,
      KeyEvent.KEYCODE_NUMPAD_ENTER -> "select"
      KeyEvent.KEYCODE_MENU,
      KeyEvent.KEYCODE_SETTINGS -> "menu"
      KeyEvent.KEYCODE_BUTTON_X,
      KeyEvent.KEYCODE_TV_CONTENTS_MENU -> "options"
      KeyEvent.KEYCODE_INFO -> "info"
      KeyEvent.KEYCODE_GUIDE -> "guide"
      KeyEvent.KEYCODE_LAST_CHANNEL -> "lastChannel"
      KeyEvent.KEYCODE_MEDIA_AUDIO_TRACK -> "audioTrack"
      KeyEvent.KEYCODE_CAPTIONS -> "captions"
      KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> "playPause"
      KeyEvent.KEYCODE_MEDIA_PLAY -> "play"
      KeyEvent.KEYCODE_MEDIA_PAUSE -> "pause"
      KeyEvent.KEYCODE_MEDIA_REWIND -> "rewind"
      KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> "fastForward"
      KeyEvent.KEYCODE_CHANNEL_UP -> "channelUp"
      KeyEvent.KEYCODE_CHANNEL_DOWN -> "channelDown"
      in KeyEvent.KEYCODE_0..KeyEvent.KEYCODE_9 -> "digit"
      KeyEvent.KEYCODE_DEL -> "backspace"
      else -> null
    }

    if (eventType != null) {
      val isActionKey =
        eventType == "select" ||
          eventType == "menu" ||
          eventType == "options" ||
          eventType == "info" ||
          eventType == "guide" ||
          eventType == "lastChannel" ||
          eventType == "digit" ||
          eventType == "backspace" ||
          eventType == "playPause" ||
          eventType == "play" ||
          eventType == "pause" ||
          eventType == "audioTrack" ||
          eventType == "captions"
      val isMediaToggle = eventType == "playPause" || eventType == "play" || eventType == "pause"
      val shouldEmit = event.action == KeyEvent.ACTION_DOWN && (!isActionKey || event.repeatCount == 0)
      if (shouldEmit && (!isMediaToggle || JioTVKeyBridge.shouldDispatchMediaToggle())) {
        val digitValue = if (isDigitKey) keyCode - KeyEvent.KEYCODE_0 else null
        emitTVKeyEvent(eventType, keyCode, digitValue)
      }

      // Consume DPAD, Select, Menu, Options, Info, Guide, LastChannel, and actively claimed digits/backspace
      // for both ACTION_DOWN and ACTION_UP so Android's native focus never moves under JS.
      return when (eventType) {
        "up", "down", "left", "right", "select", "menu", "options", "info", "guide", "lastChannel", "digit", "backspace" -> true
        else -> super.dispatchKeyEvent(event)
      }
    }

    return super.dispatchKeyEvent(event)
  }

  private fun emitTVKeyEvent(eventType: String, keyCode: Int, digit: Int? = null) {
    try {
      val mainApp = application as? MainApplication
      val reactContext: ReactContext? = mainApp?.reactHost?.currentReactContext
        ?: (application as? ReactApplication)?.reactNativeHost?.reactInstanceManager?.currentReactContext

      if (reactContext == null) {
        android.util.Log.w("DoggyTV", "emitTVKeyEvent: reactContext is null, event dropped")
        return
      }

      val params = Arguments.createMap().apply {
        putString("eventType", eventType)
        putInt("keyCode", keyCode)
        if (digit != null) {
          putInt("digit", digit)
        }
      }

      reactContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("onTVKeyEvent", params)
    } catch (e: Exception) {
      android.util.Log.e("DoggyTV", "emitTVKeyEvent error: ${e.message}", e)
    }
  }

  override fun getMainComponentName(): String = "main"

  override fun createReactActivityDelegate(): ReactActivityDelegate {
    return ReactActivityDelegateWrapper(
          this,
          BuildConfig.IS_NEW_ARCHITECTURE_ENABLED,
          object : DefaultReactActivityDelegate(
              this,
              mainComponentName,
              fabricEnabled
          ){})
  }

  override fun invokeDefaultOnBackPressed() {
      if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.R) {
          if (!moveTaskToBack(false)) {
              super.invokeDefaultOnBackPressed()
          }
          return
      }
      super.invokeDefaultOnBackPressed()
  }
}
