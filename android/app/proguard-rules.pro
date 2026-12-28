# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# react-native-reanimated
-keep class com.swmansion.reanimated.** { *; }
-keep class com.facebook.react.turbomodule.** { *; }

# Add any project specific keep options here:

# BEGIN JIOTV_KEEP
# Keep Expo Modules API entry points & DSL-reflected module/view classes
-keep class icu.jehadurre.jiotv.JioTVModule { *; }
-keep class icu.jehadurre.jiotv.JioTVPlayerView { *; }
-keep class icu.jehadurre.jiotv.JioTVPlaybackController { public *; }
-keepclassmembers class icu.jehadurre.jiotv.JioErrorCode { *; }
-keepclassmembers class icu.jehadurre.jiotv.JioDiagEventCode { *; }
# Keep Media3 DRM callback & load-error policy subclasses
-keep class icu.jehadurre.jiotv.JioMediaDrmCallback { *; }
-keep class icu.jehadurre.jiotv.JioLoadErrorHandlingPolicy { *; }
-keep class icu.jehadurre.jiotv.JioHttpDataSource { *; }
# END JIOTV_KEEP
