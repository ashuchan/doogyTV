package icu.jehadurre.jiotv

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.drm.ExoMediaDrm
import androidx.media3.exoplayer.drm.MediaDrmCallback
import androidx.media3.exoplayer.drm.MediaDrmCallbackException
import java.io.ByteArrayOutputStream
import java.util.UUID

/**
 * Direct MediaDrmCallback (never HttpMediaDrmCallback) with zero shared mutable header maps.
 *
 * Strictly splits Widevine device provisioning from content license key requests:
 * - executeProvisionRequest: unauthenticated HTTPS-only policy, dedicated provisioning host
 *   allowlist, ZERO Jio auth/session headers, ZERO JWT refresh retry on 401/403, and Media3
 *   1.5.1's verified wire format (`defaultUrl + "&signedRequest=" + utf8(data)`, empty POST body).
 * - executeKeyRequest: fresh immutable auth header snapshot + fresh immutable DataSpec POST
 *   against Jio license allowlist + max 1 single-flight JWT refresh retry on 401/403.
 */
@UnstableApi
class JioMediaDrmCallback(
  private val licenseDataSourceFactory: HttpDataSource.Factory,
  private val provisioningDataSourceFactory: HttpDataSource.Factory,
  private val defaultLicenseUrl: String = "",
  private val authHeaderSnapshotProvider: () -> Map<String, String>,
  private val refreshAuthOnUnauthorized: () -> Boolean,
  private val provisioningAllowedHosts: Set<String> = JioHttpPolicy.DEFAULT_PROVISIONING_ALLOWED_HOSTS,
  private val licenseAllowedHosts: Set<String> = JioHttpPolicy.DEFAULT_JIO_ALLOWED_HOSTS
) : MediaDrmCallback {

  override fun executeProvisionRequest(
    uuid: UUID,
    request: ExoMediaDrm.ProvisionRequest
  ): ByteArray {
    val defaultUrl = request.defaultUrl
    if (defaultUrl.isBlank()) {
      throw wrapException(Uri.EMPTY, IllegalStateException("Missing provisioning URL"))
    }
    val separator = if (defaultUrl.contains("?")) "&" else "?"
    val signedPayload = String(request.data, Charsets.UTF_8)
    val fullUrl = "$defaultUrl${separator}signedRequest=$signedPayload"
    val parsedUri = try {
      java.net.URI(fullUrl)
    } catch (e: Exception) {
      throw wrapException(Uri.EMPTY, JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT, cause = e))
    }
    val host = try {
      JioUrlSecurity.normalizeAndValidateHost(parsedUri.host)
    } catch (e: JioCodedException) {
      throw wrapException(Uri.parse(defaultUrl), e)
    }
    if (!JioUrlSecurity.isHostAllowlisted(host, provisioningAllowedHosts)) {
      throw wrapException(
        Uri.parse(defaultUrl),
        JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT)
      )
    }

    val spec = DataSpec.Builder()
      .setUri(Uri.parse(fullUrl))
      .setHttpMethod(DataSpec.HTTP_METHOD_POST)
      .setHttpBody(null)
      .setHttpRequestHeaders(emptyMap())
      .build()

    // Dedicated unauthenticated DataSource; zero Jio headers and zero JWT refresh retries.
    return executeSinglePost(provisioningDataSourceFactory.createDataSource(), spec)
  }

  override fun executeKeyRequest(
    uuid: UUID,
    request: ExoMediaDrm.KeyRequest
  ): ByteArray {
    val licenseUrl = request.licenseServerUrl.takeIf { it.isNotBlank() } ?: defaultLicenseUrl
    if (licenseUrl.isBlank()) {
      throw wrapException(Uri.EMPTY, IllegalStateException("Missing license URL"))
    }
    val parsedUri = try {
      java.net.URI(licenseUrl)
    } catch (e: Exception) {
      throw wrapException(Uri.EMPTY, JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT, cause = e))
    }
    val host = try {
      JioUrlSecurity.normalizeAndValidateHost(parsedUri.host)
    } catch (e: JioCodedException) {
      throw wrapException(Uri.parse(licenseUrl), e)
    }
    if (!JioUrlSecurity.isHostAllowlisted(host, licenseAllowedHosts)) {
      throw wrapException(
        Uri.parse(licenseUrl),
        JioCodedException(JioErrorCode.JIO_INSECURE_TRANSPORT)
      )
    }

    val contentType = if (uuid == C.CLEARKEY_UUID) "application/json" else "application/octet-stream"

    var attempt = 0
    while (true) {
      val headers = LinkedHashMap<String, String>()
      headers["Content-Type"] = contentType
      // Immutable snapshot per attempt (never mutated across concurrent calls).
      val snapshot = authHeaderSnapshotProvider()
      headers.putAll(snapshot)
      headers["Content-Type"] = contentType

      val spec = DataSpec.Builder()
        .setUri(Uri.parse(licenseUrl))
        .setHttpMethod(DataSpec.HTTP_METHOD_POST)
        .setHttpBody(request.data)
        .setHttpRequestHeaders(java.util.Collections.unmodifiableMap(headers))
        .build()

      try {
        return executeSinglePost(licenseDataSourceFactory.createDataSource(), spec)
      } catch (e: MediaDrmCallbackException) {
        val code = (e.cause as? HttpDataSource.InvalidResponseCodeException)?.responseCode
        if ((code == 401 || code == 403) && attempt == 0 && refreshAuthOnUnauthorized()) {
          attempt++
          continue
        }
        throw e
      }
    }
  }

  private fun executeSinglePost(ds: HttpDataSource, spec: DataSpec): ByteArray {
    var bytesLoaded = 0L
    return try {
      ds.open(spec)
      val out = ByteArrayOutputStream()
      val buf = ByteArray(4096)
      while (true) {
        val n = ds.read(buf, 0, buf.size)
        if (n == C.RESULT_END_OF_INPUT) break
        bytesLoaded += n
        out.write(buf, 0, n)
      }
      out.toByteArray()
    } catch (e: Exception) {
      throw MediaDrmCallbackException(
        spec,
        ds.uri ?: spec.uri,
        ds.responseHeaders,
        bytesLoaded,
        e
      )
    } finally {
      try {
        ds.close()
      } catch (_: Exception) {
      }
    }
  }

  private fun wrapException(uri: Uri, cause: Throwable): MediaDrmCallbackException {
    val spec = DataSpec.Builder().setUri(uri).build()
    return MediaDrmCallbackException(spec, uri, emptyMap(), 0L, cause)
  }
}
