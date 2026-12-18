package com.aizh.documentscanner;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Document Scanner — thin Android shell around the bundled PWA.
 *
 * The web app (web/) is compiled into assets/www and served to the WebView
 * from the virtual origin https://appassets.androidplatform.net through
 * shouldInterceptRequest(). No INTERNET permission is requested: every
 * asset (including the OCR engine, wasm and language data) ships in the APK.
 */
public class MainActivity extends Activity {
    private static final String TAG = "DocScanner";
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://appassets.androidplatform.net/index.html";

    private static final int REQ_CAMERA_PERM = 4201;
    private static final int REQ_FILE_CHOOSER = 4202;
    private static final int REQ_CAPTURE = 4203;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private PermissionRequest pendingPermissionRequest;
    private Uri captureUri;

    private final Map<String, PendingOut> pending = new ConcurrentHashMap<>();

    private static final class PendingOut {
        OutputStream out;
        Uri uri;
        File file;
        String displayName;
        String mime;
        boolean share;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);

        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            try { WebView.setWebContentsDebuggingEnabled(true); } catch (Throwable ignored) { }
        }

        webView = new WebView(this);
        webView.setBackgroundColor(0xFF0B1220);
        webView.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
        setContentView(webView);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " DocumentScannerApp/1.0");

        webView.setWebViewClient(new AssetClient(this));
        webView.setWebChromeClient(new ChromeClient());
        webView.addJavascriptInterface(new Bridge(), "DocScannerAndroid");

        boolean restored = false;
        if (savedInstanceState != null) {
            try { restored = webView.restoreState(savedInstanceState) != null; } catch (Throwable ignored) { }
        }
        if (!restored) webView.loadUrl(START_URL);
    }

    // ------------------------------------------------------------------ assets

    private static final class AssetClient extends WebViewClient {
        private final MainActivity act;

        AssetClient(MainActivity act) { this.act = act; }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (url != null && APP_HOST.equals(url.getHost())) {
                return act.serveAsset(url.getPath());
            }
            return null;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (url != null && APP_HOST.equals(url.getHost())) return false;
            // The app is fully offline; external links (if any) open in the browser.
            try {
                act.startActivity(new Intent(Intent.ACTION_VIEW, url));
            } catch (Exception ignored) { }
            return true;
        }
    }

    private static final Map<String, String> MIME = new HashMap<>();
    static {
        MIME.put("html", "text/html");
        MIME.put("htm", "text/html");
        MIME.put("js", "application/javascript");
        MIME.put("mjs", "application/javascript");
        MIME.put("css", "text/css");
        MIME.put("json", "application/json");
        MIME.put("webmanifest", "application/manifest+json");
        MIME.put("png", "image/png");
        MIME.put("jpg", "image/jpeg");
        MIME.put("jpeg", "image/jpeg");
        MIME.put("svg", "image/svg+xml");
        MIME.put("ico", "image/x-icon");
        MIME.put("gz", "application/gzip");
        MIME.put("wasm", "application/wasm");
        MIME.put("txt", "text/plain");
    }

    private static boolean isTextMime(String mime) {
        return mime.startsWith("text/")
                || mime.equals("application/javascript")
                || mime.equals("application/json")
                || mime.equals("application/manifest+json")
                || mime.equals("image/svg+xml");
    }

    private WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                new HashMap<>(), new ByteArrayInputStream(new byte[0]));
    }

    private final Map<String, byte[]> gzCache = new ConcurrentHashMap<>();

    private static byte[] gzipBytes(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
        try (java.util.zip.GZIPOutputStream gz = new java.util.zip.GZIPOutputStream(bos)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) gz.write(buf, 0, n);
        }
        return bos.toByteArray();
    }

    private WebResourceResponse streamResponse(String mime, InputStream body) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        headers.put("X-Content-Type-Options", "nosniff");
        return new WebResourceResponse(mime, isTextMime(mime) ? "utf-8" : null, 200, "OK", headers, body);
    }

    private WebResourceResponse serveAsset(String path) {
        if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
        String rel = path.startsWith("/") ? path.substring(1) : path;
        if (rel.contains("..") || rel.contains("\\")) return notFound();
        int dot = rel.lastIndexOf('.');
        String ext = dot >= 0 ? rel.substring(dot + 1).toLowerCase(Locale.US) : "";
        String mime = MIME.getOrDefault(ext, "application/octet-stream");
        try {
            InputStream is = getAssets().open("www/" + rel);
            return streamResponse(mime, is);
        } catch (IOException e) {
            // aapt2 transparently gunzips assets whose names end in ".gz" at pack time and
            // stores them without the suffix (e.g. "chi_sim.traineddata.gz" -> asset
            // "chi_sim.traineddata"). tesseract.js still asks for the ".gz" URL, so
            // re-create a real gzip stream on the fly and cache it in memory.
            if (rel.endsWith(".gz")) {
                byte[] gz = gzCache.get(rel);
                if (gz == null) {
                    try (InputStream raw = getAssets().open("www/" + rel.substring(0, rel.length() - 3))) {
                        gz = gzipBytes(raw);
                        gzCache.put(rel, gz);
                    } catch (IOException e2) {
                        Log.w(TAG, "asset not found: " + rel);
                        return notFound();
                    }
                }
                return streamResponse("application/gzip", new ByteArrayInputStream(gz));
            }
            Log.w(TAG, "asset not found: " + rel);
            return notFound();
        }
    }

    // -------------------------------------------------------------- web chrome

    private final class ChromeClient extends WebChromeClient {
        @Override
        public void onPermissionRequest(final PermissionRequest request) {
            runOnUiThread(() -> {
                boolean wantsVideo = false;
                for (String res : request.getResources()) {
                    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) wantsVideo = true;
                }
                if (!wantsVideo) {
                    request.deny();
                    return;
                }
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                } else {
                    if (pendingPermissionRequest != null) {
                        try { pendingPermissionRequest.deny(); } catch (Throwable ignored) { }
                    }
                    pendingPermissionRequest = request;
                    requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA_PERM);
                }
            });
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (pendingPermissionRequest == request) pendingPermissionRequest = null;
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (filePathCallback != null) {
                try { filePathCallback.onReceiveValue(null); } catch (Throwable ignored) { }
            }
            filePathCallback = callback;
            try {
                if (params.isCaptureEnabled()) {
                    File dir = new File(getCacheDir(), "capture");
                    if (!dir.exists() && !dir.mkdirs()) throw new IOException("cannot create capture dir");
                    File out = new File(dir, "capture_" + System.currentTimeMillis() + ".jpg");
                    captureUri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", out);
                    Intent take = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    take.putExtra(MediaStore.EXTRA_OUTPUT, captureUri);
                    take.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivityForResult(take, REQ_CAPTURE);
                } else {
                    boolean multiple = params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;
                    Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                    pick.addCategory(Intent.CATEGORY_OPENABLE);
                    pick.setType("image/*");
                    pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
                    pick.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivityForResult(Intent.createChooser(pick, getString(R.string.pick_images)), REQ_FILE_CHOOSER);
                }
                return true;
            } catch (Exception e) {
                Log.w(TAG, "file chooser failed", e);
                filePathCallback = null;
                return false;
            }
        }

        @Override
        public boolean onConsoleMessage(ConsoleMessage msg) {
            Log.d(TAG, "[web] " + msg.message() + " (" + msg.sourceId() + ":" + msg.lineNumber() + ")");
            return true;
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_CAMERA_PERM && pendingPermissionRequest != null) {
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            try {
                if (granted) pendingPermissionRequest.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                else pendingPermissionRequest.deny();
            } catch (Throwable ignored) { }
            pendingPermissionRequest = null;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE_CHOOSER) {
            Uri[] result = null;
            if (data != null && resultCode == RESULT_OK) {
                if (data.getClipData() != null) {
                    int n = data.getClipData().getItemCount();
                    result = new Uri[n];
                    for (int i = 0; i < n; i++) result[i] = data.getClipData().getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    result = new Uri[]{data.getData()};
                }
            }
            if (filePathCallback != null) filePathCallback.onReceiveValue(result);
            filePathCallback = null;
        } else if (requestCode == REQ_CAPTURE) {
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(captureUri != null && resultCode == RESULT_OK ? new Uri[]{captureUri} : null);
            }
            filePathCallback = null;
            captureUri = null;
        }
    }

    // ------------------------------------------------------------- JS bridge

    private static String sanitize(String name) {
        String s = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]+", " ").trim();
        if (s.startsWith(".")) s = s.substring(1);
        if (s.length() > 80) s = s.substring(0, 80);
        return s.isEmpty() ? "document.pdf" : s;
    }

    private final class Bridge {
        @JavascriptInterface
        public String getAppInfo() {
            return "{\"platform\":\"android\",\"version\":\"1.0.0\",\"sdk\":" + Build.VERSION.SDK_INT + "}";
        }

        /** Start writing a file into the public Downloads folder (MediaStore). Returns a token. */
        @JavascriptInterface
        public String beginSave(String filename, String mime) {
            try {
                String name = sanitize(filename);
                String type = (mime == null || mime.isEmpty()) ? "application/octet-stream" : mime;
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                v.put(MediaStore.MediaColumns.MIME_TYPE, type);
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                v.put(MediaStore.MediaColumns.IS_PENDING, 1);
                Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) return "ERR:cannot create file";
                OutputStream os = getContentResolver().openOutputStream(uri);
                if (os == null) return "ERR:cannot open file";
                String token = UUID.randomUUID().toString();
                PendingOut p = new PendingOut();
                p.out = os; p.uri = uri; p.displayName = name; p.mime = type; p.share = false;
                pending.put(token, p);
                return token;
            } catch (Exception e) {
                Log.w(TAG, "beginSave failed", e);
                return "ERR:" + e.getMessage();
            }
        }

        /** Start writing a file into the app cache for sharing. Returns a token. */
        @JavascriptInterface
        public String beginShare(String filename, String mime) {
            try {
                String name = sanitize(filename);
                File dir = new File(getCacheDir(), "share");
                if (!dir.exists() && !dir.mkdirs()) return "ERR:cannot create share dir";
                File outFile = new File(dir, name);
                OutputStream os = new FileOutputStream(outFile);
                String token = UUID.randomUUID().toString();
                PendingOut p = new PendingOut();
                p.out = os; p.file = outFile; p.displayName = name;
                p.mime = (mime == null || mime.isEmpty()) ? "application/octet-stream" : mime;
                p.share = true;
                pending.put(token, p);
                return token;
            } catch (Exception e) {
                Log.w(TAG, "beginShare failed", e);
                return "ERR:" + e.getMessage();
            }
        }

        /** Append a base64 chunk (the web layer sends ~192 KB slices). */
        @JavascriptInterface
        public String writeChunk(String token, String base64) {
            PendingOut p = pending.get(token);
            if (p == null) return "ERR:unknown token";
            try {
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                synchronized (p) {
                    p.out.write(data);
                }
                return "OK";
            } catch (Exception e) {
                return "ERR:" + e.getMessage();
            }
        }

        /** Close the stream; publish the MediaStore entry or open the share sheet. Returns JSON. */
        @JavascriptInterface
        public String finishSave(String token) {
            PendingOut p = pending.remove(token);
            if (p == null) return "{\"ok\":false,\"error\":\"unknown token\"}";
            try {
                synchronized (p) {
                    p.out.flush();
                    p.out.close();
                }
                if (p.share) {
                    Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", p.file);
                    Intent send = new Intent(Intent.ACTION_SEND);
                    send.setType(p.mime);
                    send.putExtra(Intent.EXTRA_STREAM, uri);
                    send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    final Intent chooser = Intent.createChooser(send, p.displayName);
                    runOnUiThread(() -> {
                        try { startActivity(chooser); } catch (Exception e) { Log.w(TAG, "share failed", e); }
                    });
                    return "{\"ok\":true,\"displayName\":" + JSONObject.quote(p.displayName) + "}";
                }
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.IS_PENDING, 0);
                getContentResolver().update(p.uri, v, null, null);
                return "{\"ok\":true,\"displayName\":" + JSONObject.quote(p.displayName)
                        + ",\"uri\":" + JSONObject.quote(p.uri.toString()) + "}";
            } catch (Exception e) {
                Log.w(TAG, "finishSave failed", e);
                try { p.out.close(); } catch (Throwable ignored) { }
                return "{\"ok\":false,\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}";
            }
        }

        @JavascriptInterface
        public String finishShare(String token) {
            return finishSave(token);
        }

        @JavascriptInterface
        public void toast(String msg) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
        }
    }

    // ----------------------------------------------------------------- lifecycle

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript(
                "(function(){try{return !!(window.__handleBack && window.__handleBack());}catch(e){return false;}})()",
                value -> {
                    if (!"true".equals(value)) finish();
                });
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    protected void onPause() {
        if (webView != null) webView.onPause();
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) webView.onResume();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            try {
                webView.removeJavascriptInterface("DocScannerAndroid");
                webView.destroy();
            } catch (Throwable ignored) { }
            webView = null;
        }
        for (PendingOut p : pending.values()) {
            try { p.out.close(); } catch (Throwable ignored) { }
        }
        pending.clear();
        super.onDestroy();
    }
}