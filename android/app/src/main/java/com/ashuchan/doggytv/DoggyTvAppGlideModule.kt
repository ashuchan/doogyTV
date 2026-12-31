package com.ashuchan.doggytv

import android.content.Context
import com.ashuchan.tvmemory.DoggyGlidePolicy
import com.bumptech.glide.GlideBuilder
import com.bumptech.glide.annotation.GlideModule
import com.bumptech.glide.module.AppGlideModule

@GlideModule
class DoggyTvAppGlideModule : AppGlideModule() {
  override fun applyOptions(context: Context, builder: GlideBuilder) {
    super.applyOptions(context, builder)
    DoggyGlidePolicy.applyBounds(context, builder)
  }

  override fun isManifestParsingEnabled(): Boolean = false
}
