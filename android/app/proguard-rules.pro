# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

-keep class com.facebook.react.turbomodule.** { *; }

# Add any project specific keep options here:

# BEGIN JIOTV_KEEP
# Keep Expo Modules API entry points & DSL-reflected module/view classes
-keep class com.ashuchan.jiotv.JioTVModule { *; }
-keep class com.ashuchan.jiotv.JioTVPlayerView { *; }
-keep class com.ashuchan.jiotv.JioTVPlaybackController { public *; }
-keepclassmembers class com.ashuchan.jiotv.JioErrorCode { *; }
-keepclassmembers class com.ashuchan.jiotv.JioDiagEventCode { *; }
# Keep Media3 DRM callback & load-error policy subclasses
-keep class com.ashuchan.jiotv.JioMediaDrmCallback { *; }
-keep class com.ashuchan.jiotv.JioLoadErrorHandlingPolicy { *; }
-keep class com.ashuchan.jiotv.JioHttpDataSource { *; }
# END JIOTV_KEEP

# BEGIN TV_MEMORY_KEEP
# Keep Glide AppGlideModule and generated Glide classes
-keep public class com.ashuchan.doggytv.DoggyTvAppGlideModule { *; }
-keep public class * extends com.bumptech.glide.module.AppGlideModule { *; }
-keep class com.bumptech.glide.GeneratedAppGlideModuleImpl { *; }
-keep public class * implements com.bumptech.glide.module.GlideModule { *; }

# Keep TvMemory module classes and registry
-keep class com.ashuchan.tvmemory.** { *; }
-keepclasseswithmembers class com.ashuchan.tvmemory.** { *; }

# Keep Glide annotations and enum values for DecodeFormat
-keepattributes *Annotation*
-keepclassmembers enum com.bumptech.glide.load.DecodeFormat { *; }

# Keep React Native 0.76 Fabric Binding interface referenced via JNI descriptor (FabricUIManager.mBinding)
-keep class com.facebook.react.fabric.Binding { *; }
# END TV_MEMORY_KEEP
