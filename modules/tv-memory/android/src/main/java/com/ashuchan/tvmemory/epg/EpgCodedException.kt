package com.ashuchan.tvmemory.epg

class EpgCodedException(
  val errorCode: EpgErrorCode,
  message: String,
  cause: Throwable? = null
) : Exception("${errorCode.name}: $message", cause)
