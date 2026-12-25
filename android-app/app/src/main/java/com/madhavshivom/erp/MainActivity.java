package com.madhavshivom.erp;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.NotificationManagerCompat;

import com.google.firebase.messaging.FirebaseMessaging;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

public class MainActivity extends AppCompatActivity {

    private static final String ERP_URL = "https://madhav.drshyam.online";
    private static final String ERP_HOST = "madhav.drshyam.online";
    private static final String ERP_HOST_ALT = "shivom.drshyam.online";
    private static final int FILE_CHOOSER_REQUEST_CODE = 1001;
    private static final int CAMERA_PERMISSION_REQUEST_CODE = 1002;
    private static final int DIRECT_CAMERA_REQUEST_CODE = 1003;
    private static final int NOTIFICATION_PERMISSION_REQUEST_CODE = 1004;
    private static final int SMS_PERMISSION_REQUEST_CODE = 1005;

    private static MainActivity instance;

    private WebView webView;
    private ProgressBar progressBar;
    private LinearLayout offlineView;
    private long lastBackPressTime = 0L;
    private ValueCallback<Uri[]> uploadMessage;
    private Uri cameraImageUri;
    private String directCameraTarget = "col";
    private PermissionRequest pendingPermissionRequest;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        instance = this;
        setContentView(R.layout.activity_main);

        webView = findViewById(R.id.erpWebView);
        progressBar = findViewById(R.id.topProgressBar);
        offlineView = findViewById(R.id.offlineView);
        Button btnRetry = findViewById(R.id.btnRetry);

        btnRetry.setOnClickListener(v -> {
            offlineView.setVisibility(View.GONE);
            webView.setVisibility(View.VISIBLE);
            webView.loadUrl(ERP_URL);
        });

        // Request runtime Camera permission if not granted
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_PERMISSION_REQUEST_CODE);
            }
        }

        setupWebView();
        setupBackNavigation();
        initFcmAndCheckNotificationPermission();

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(ERP_URL);
        }
    }

    public static void onFcmTokenReceived(final String token) {
        if (instance != null && instance.webView != null) {
            instance.runOnUiThread(() -> instance.sendFcmTokenToWebView(token));
        }
    }

    private void sendFcmTokenToWebView(String token) {
        if (webView != null && token != null && !token.isEmpty()) {
            String js = "if (typeof registerFcmTokenFromApp === 'function') { registerFcmTokenFromApp(" + JSONObject.quote(token) + "); }";
            webView.evaluateJavascript(js, null);
        }
    }

    private void initFcmAndCheckNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_PERMISSION_REQUEST_CODE);
            }
        }

        FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
            if (!task.isSuccessful()) {
                android.util.Log.w("ERP_FCM", "Fetching FCM registration token failed", task.getException());
                return;
            }
            String token = task.getResult();
            android.util.Log.d("ERP_FCM", "FCM Token: " + token);
            getSharedPreferences("ERP_PREFS", MODE_PRIVATE)
                    .edit()
                    .putString("fcm_token", token)
                    .apply();
            sendFcmTokenToWebView(token);
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        checkAndEnforceNotificationSetting();
        String cachedToken = getSharedPreferences("ERP_PREFS", MODE_PRIVATE).getString("fcm_token", null);
        if (cachedToken != null) {
            sendFcmTokenToWebView(cachedToken);
        }
        SmsGatewayHelper.processPendingAsync(this);
    }

    @Override
    protected void onPause() {
        super.onPause();
        try {
            CookieManager.getInstance().flush();
        } catch (Exception ignored) {
        }
    }

    @Override
    protected void onStop() {
        super.onStop();
        try {
            CookieManager.getInstance().flush();
        } catch (Exception ignored) {
        }
    }

    private void syncAuthCookieFromPrefs(String token) {
        try {
            CookieManager cookieManager = CookieManager.getInstance();
            cookieManager.setAcceptCookie(true);
            String clean = token != null ? token.trim() : "";
            String cookieValue = clean.isEmpty()
                    ? "erp_session=; Path=/; Max-Age=0; Secure; SameSite=Lax"
                    : "erp_session=" + Uri.encode(clean) + "; Path=/; Max-Age=315360000; Secure; SameSite=Lax";
            cookieManager.setCookie("https://" + ERP_HOST, cookieValue);
            cookieManager.setCookie("https://" + ERP_HOST_ALT, cookieValue);
            cookieManager.flush();
        } catch (Exception ignored) {
        }
    }

    private void checkAndEnforceNotificationSetting() {
        NotificationManagerCompat notificationManager = NotificationManagerCompat.from(this);
        if (!notificationManager.areNotificationsEnabled()) {
            new androidx.appcompat.app.AlertDialog.Builder(this)
                    .setTitle("Notifications Required")
                    .setMessage("Urgent ERP Order, Dispatch, and Chat notifications are mandatory. Please turn Notifications ON to continue using the app.")
                    .setCancelable(false)
                    .setPositiveButton("Open Settings", (dialog, which) -> {
                        Intent intent = new Intent();
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            intent.setAction(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                            intent.putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName());
                        } else {
                            intent.setAction("android.settings.APP_NOTIFICATION_SETTINGS");
                            intent.putExtra("app_package", getPackageName());
                            intent.putExtra("app_uid", getApplicationInfo().uid);
                        }
                        startActivity(intent);
                    })
                    .show();
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (instance == this) {
            instance = null;
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setupWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setSupportZoom(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setMediaPlaybackRequiresUserGesture(false);

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(webView, true);

        String savedAuthToken = getSharedPreferences("ERP_PREFS", MODE_PRIVATE).getString("auth_token", "");
        if (savedAuthToken != null && !savedAuthToken.trim().isEmpty()) {
            syncAuthCookieFromPrefs(savedAuthToken);
        }

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidApp");

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress < 100) {
                    progressBar.setVisibility(View.VISIBLE);
                    progressBar.setProgress(newProgress);
                } else {
                    progressBar.setVisibility(View.GONE);
                }
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                            pendingPermissionRequest = request;
                            requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_PERMISSION_REQUEST_CODE);
                            return;
                        }
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                        request.grant(request.getResources());
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback, FileChooserParams fileChooserParams) {
                if (uploadMessage != null) {
                    uploadMessage.onReceiveValue(null);
                    uploadMessage = null;
                }
                uploadMessage = filePathCallback;

                // 1. Camera Intent with pre-allocated safe content:// Uri
                Intent takePictureIntent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                try {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Images.Media.TITLE, "Receipt_" + System.currentTimeMillis() + ".jpg");
                    values.put(MediaStore.Images.Media.DESCRIPTION, "Madhav ERP Payment Proof");
                    cameraImageUri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                    if (cameraImageUri != null) {
                        takePictureIntent.putExtra(MediaStore.EXTRA_OUTPUT, cameraImageUri);
                    }
                } catch (Exception e) {
                    cameraImageUri = null;
                }

                // 2. Gallery / Document Intent
                Intent contentSelectionIntent = new Intent(Intent.ACTION_GET_CONTENT);
                contentSelectionIntent.addCategory(Intent.CATEGORY_OPENABLE);
                contentSelectionIntent.setType("image/*");

                Intent[] intentArray;
                if (cameraImageUri != null) {
                    intentArray = new Intent[]{takePictureIntent};
                } else {
                    intentArray = new Intent[0];
                }

                Intent chooserIntent = new Intent(Intent.ACTION_CHOOSER);
                chooserIntent.putExtra(Intent.EXTRA_INTENT, contentSelectionIntent);
                chooserIntent.putExtra(Intent.EXTRA_TITLE, "Select Receipt Photo or Open Camera");
                chooserIntent.putExtra(Intent.EXTRA_INITIAL_INTENTS, intentArray);

                try {
                    startActivityForResult(chooserIntent, FILE_CHOOSER_REQUEST_CODE);
                } catch (ActivityNotFoundException e) {
                    uploadMessage = null;
                    Toast.makeText(MainActivity.this, "Cannot open file/camera chooser", Toast.LENGTH_SHORT).show();
                    return false;
                }
                return true;
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                progressBar.setVisibility(View.VISIBLE);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                progressBar.setVisibility(View.GONE);
                CookieManager.getInstance().flush();
                String cachedToken = getSharedPreferences("ERP_PREFS", MODE_PRIVATE).getString("fcm_token", null);
                if (cachedToken != null && !cachedToken.isEmpty()) {
                    sendFcmTokenToWebView(cachedToken);
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;

                String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
                String host = uri.getHost() != null ? uri.getHost().toLowerCase() : "";

                // Handle WhatsApp, Phone Dialer, SMS, Email natively
                if ("whatsapp".equals(scheme)
                        || "tel".equals(scheme)
                        || "mailto".equals(scheme)
                        || "sms".equals(scheme)
                        || host.equals("wa.me")
                        || host.endsWith(".whatsapp.com")
                        || host.equals("whatsapp.com")) {
                    openExternalUri(uri);
                    return true;
                }

                // Open APK downloads in external browser/downloader so Android shows progress & install prompt
                String path = uri.getPath() != null ? uri.getPath().toLowerCase() : "";
                if (path.endsWith(".apk")) {
                    openExternalUri(uri);
                    return true;
                }

                // Keep our ERP portal inside the WebView over HTTPS only
                if ("https".equals(scheme)
                        && (host.endsWith("drshyam.online") || host.endsWith(ERP_HOST) || host.endsWith(ERP_HOST_ALT) || host.endsWith("mserp.workers.dev") || host.endsWith("madhavshivom.workers.dev"))) {
                    return false;
                }

                // Open any other external links in default browser
                if ("https".equals(scheme) || "http".equals(scheme)) {
                    openExternalUri(uri);
                    return true;
                }

                return false;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    webView.setVisibility(View.GONE);
                    offlineView.setVisibility(View.VISIBLE);
                }
            }
        });

        webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (url == null) return;
            if (url.startsWith("http://") || url.startsWith("https://")) {
                openExternalUri(Uri.parse(url));
            } else if (url.startsWith("data:")) {
                try {
                    int commaIdx = url.indexOf(',');
                    if (commaIdx > 0) {
                        String meta = url.substring(5, commaIdx);
                        String b64 = url.substring(commaIdx + 1);
                        String mime = meta.split(";")[0];
                        String ext = mime.contains("png") ? ".png" : mime.contains("jpeg") ? ".jpg" : mime.contains("json") ? ".json" : ".bin";
                        saveBytesToDownloads("Madhav_ERP_" + System.currentTimeMillis() + ext, mime, Base64.decode(b64, Base64.DEFAULT));
                    }
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Download failed: " + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    private void openExternalUri(Uri uri) {
        try {
            String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
            Intent intent;
            if ("tel".equals(scheme)) {
                intent = new Intent(Intent.ACTION_DIAL, uri);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_CLEAR_TASK);
            } else {
                intent = new Intent(Intent.ACTION_VIEW, uri);
            }
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "No app found to handle this link.", Toast.LENGTH_SHORT).show();
        }
    }

    private void setupBackNavigation() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack();
                } else {
                    long now = System.currentTimeMillis();
                    if (now - lastBackPressTime < 2000L) {
                        finish();
                    } else {
                        lastBackPressTime = now;
                        Toast.makeText(MainActivity.this, "Press back again to exit Madhav ERP", Toast.LENGTH_SHORT).show();
                    }
                }
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST_CODE) {
            if (uploadMessage != null) {
                Uri[] results = null;
                if (resultCode == RESULT_OK) {
                    if (data != null && data.getData() != null) {
                        results = new Uri[]{data.getData()};
                    } else if (data != null && data.getClipData() != null) {
                        int count = data.getClipData().getItemCount();
                        results = new Uri[count];
                        for (int i = 0; i < count; i++) {
                            results[i] = data.getClipData().getItemAt(i).getUri();
                        }
                    } else if (cameraImageUri != null) {
                        // Camera capture used EXTRA_OUTPUT
                        results = new Uri[]{cameraImageUri};
                    }
                } else if (cameraImageUri != null) {
                    try {
                        getContentResolver().delete(cameraImageUri, null, null);
                    } catch (Exception ignored) {
                    }
                    cameraImageUri = null;
                }
                uploadMessage.onReceiveValue(results);
                uploadMessage = null;
            }
        } else if (requestCode == DIRECT_CAMERA_REQUEST_CODE) {
            if (resultCode == RESULT_OK && cameraImageUri != null) {
                deliverCapturedPhotoToWebView(cameraImageUri, directCameraTarget);
            } else if (cameraImageUri != null) {
                try {
                    getContentResolver().delete(cameraImageUri, null, null);
                } catch (Exception ignored) {
                }
                cameraImageUri = null;
            }
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == CAMERA_PERMISSION_REQUEST_CODE) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                if (pendingPermissionRequest != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    pendingPermissionRequest.grant(pendingPermissionRequest.getResources());
                    pendingPermissionRequest = null;
                }
                if (webView != null) {
                    webView.evaluateJavascript("if (typeof initLiveCameraStream === 'function') { initLiveCameraStream(); }", null);
                }
            } else {
                if (pendingPermissionRequest != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                    pendingPermissionRequest.deny();
                    pendingPermissionRequest = null;
                }
                Toast.makeText(this, "Camera permission is required for in-app camera viewfinder.", Toast.LENGTH_LONG).show();
            }
        }
    }

    private void deliverCapturedPhotoToWebView(Uri imageUri, String target) {
        new Thread(() -> {
            try {
                InputStream inputStream = getContentResolver().openInputStream(imageUri);
                if (inputStream != null) {
                    Bitmap bitmap = BitmapFactory.decodeStream(inputStream);
                    inputStream.close();
                    if (bitmap != null) {
                        int maxDim = 1280;
                        int width = bitmap.getWidth();
                        int height = bitmap.getHeight();
                        if (width > maxDim || height > maxDim) {
                            float ratio = Math.min((float) maxDim / width, (float) maxDim / height);
                            width = Math.round(width * ratio);
                            height = Math.round(height * ratio);
                            bitmap = Bitmap.createScaledBitmap(bitmap, width, height, true);
                        }
                        ByteArrayOutputStream baos = new ByteArrayOutputStream();
                        bitmap.compress(Bitmap.CompressFormat.JPEG, 75, baos);
                        byte[] imageBytes = baos.toByteArray();
                        String base64Image = "data:image/jpeg;base64," + Base64.encodeToString(imageBytes, Base64.NO_WRAP);

                        runOnUiThread(() -> {
                            String js = "if (typeof window.onAndroidCameraPhotoCaptured === 'function') { window.onAndroidCameraPhotoCaptured("
                                    + JSONObject.quote(base64Image) + ", " + JSONObject.quote(target) + "); }";
                            webView.evaluateJavascript(js, null);
                        });
                    }
                }
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "Failed to process photo: " + e.getMessage(), Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    private class AndroidBridge {
        @JavascriptInterface
        public void takeCameraPhoto(final String target) {
            runOnUiThread(() -> {
                directCameraTarget = (target != null && !target.trim().isEmpty()) ? target.trim() : "col";

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                        requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_PERMISSION_REQUEST_CODE);
                        Toast.makeText(MainActivity.this, "Please allow Camera permission", Toast.LENGTH_SHORT).show();
                        return;
                    }
                }

                Intent takePictureIntent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                try {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Images.Media.TITLE, "DirectReceipt_" + System.currentTimeMillis() + ".jpg");
                    cameraImageUri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                    if (cameraImageUri != null) {
                        takePictureIntent.putExtra(MediaStore.EXTRA_OUTPUT, cameraImageUri);
                    }
                    startActivityForResult(takePictureIntent, DIRECT_CAMERA_REQUEST_CODE);
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Could not launch camera: " + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void clearCacheAndReload() {
            runOnUiThread(() -> {
                if (webView != null) {
                    webView.clearCache(true);
                    webView.reload();
                    Toast.makeText(MainActivity.this, "App refreshed with latest updates", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void printPage(final String title) {
            runOnUiThread(() -> {
                try {
                    PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                    if (printManager == null) {
                        Toast.makeText(MainActivity.this, "Print service unavailable.", Toast.LENGTH_SHORT).show();
                        return;
                    }
                    String jobName = (title != null && !title.trim().isEmpty()) ? title.trim() : "Madhav_ERP_Document";
                    PrintDocumentAdapter printAdapter = webView.createPrintDocumentAdapter(jobName);
                    printManager.print(jobName, printAdapter, new PrintAttributes.Builder().build());
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Print failed: " + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            });
        }

        private void saveBytesToDownloads(final String filename, final String mimeType, final byte[] bytes) {
            runOnUiThread(() -> {
                try {
                    String safeName = (filename != null && !filename.trim().isEmpty())
                            ? filename.replaceAll("[^a-zA-Z0-9._-]", "_")
                            : "Madhav_ERP_File";
                    String safeMime = (mimeType != null && !mimeType.trim().isEmpty())
                            ? mimeType.trim()
                            : "application/octet-stream";

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                        values.put(MediaStore.Downloads.MIME_TYPE, safeMime);
                        values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);

                        ContentResolver resolver = getContentResolver();
                        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                        if (uri != null) {
                            try (OutputStream out = resolver.openOutputStream(uri)) {
                                if (out != null) {
                                    out.write(bytes);
                                }
                            }
                            Toast.makeText(MainActivity.this, "Saved to Downloads: " + safeName, Toast.LENGTH_LONG).show();
                        }
                    } else {
                        File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                        if (!downloadsDir.exists()) {
                            downloadsDir.mkdirs();
                        }
                        File outFile = new File(downloadsDir, safeName);
                        try (FileOutputStream fos = new FileOutputStream(outFile)) {
                            fos.write(bytes);
                        }
                        Toast.makeText(MainActivity.this, "Saved to Downloads: " + safeName, Toast.LENGTH_LONG).show();
                    }
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Failed to save file: " + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            });
        }

        @JavascriptInterface
        public void saveExcelBase64(final String filename, final String base64Data) {
            try {
                String fallbackName = (filename != null && !filename.trim().isEmpty()) ? filename : "Madhav_ERP_Backup.xlsx";
                saveBytesToDownloads(
                        fallbackName,
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        Base64.decode(base64Data, Base64.DEFAULT)
                );
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "Failed to save Excel: " + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }

        @JavascriptInterface
        public void saveFileBase64(final String filename, final String mimeType, final String base64Data) {
            try {
                String cleanB64 = (base64Data != null && base64Data.contains(","))
                        ? base64Data.substring(base64Data.indexOf(',') + 1)
                        : base64Data;
                saveBytesToDownloads(filename, mimeType, Base64.decode(cleanB64, Base64.DEFAULT));
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "Failed to save file: " + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }

        @JavascriptInterface
        public String getFcmToken() {
            return getSharedPreferences("ERP_PREFS", MODE_PRIVATE).getString("fcm_token", "");
        }

        @JavascriptInterface
        public void saveAuthToken(final String token) {
            if (token != null && !token.trim().isEmpty()) {
                String clean = token.trim();
                getSharedPreferences("ERP_PREFS", MODE_PRIVATE)
                        .edit()
                        .putString("auth_token", clean)
                        .commit();
                syncAuthCookieFromPrefs(clean);
            }
        }

        @JavascriptInterface
        public String getAuthToken() {
            return getSharedPreferences("ERP_PREFS", MODE_PRIVATE).getString("auth_token", "");
        }

        @JavascriptInterface
        public void clearAuthToken() {
            getSharedPreferences("ERP_PREFS", MODE_PRIVATE)
                    .edit()
                    .remove("auth_token")
                    .commit();
            syncAuthCookieFromPrefs("");
        }

        @JavascriptInterface
        public int getAppVersionCode() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionCode;
            } catch (Exception e) {
                return 0;
            }
        }

        @JavascriptInterface
        public String getAppVersionName() {
            try {
                String v = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                return v != null ? v : "";
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public void openExternalUrl(final String targetUrl) {
            if (targetUrl == null || targetUrl.trim().isEmpty()) return;
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(targetUrl.trim()));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(intent);
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Unable to open update link", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public String getSmsGatewayConfig() {
            return SmsGatewayHelper.getConfigJson(MainActivity.this);
        }

        @JavascriptInterface
        public void setSmsGatewayConfig(final boolean enabled, final String company, final String phone) {
            SmsGatewayHelper.saveConfig(MainActivity.this, enabled, company, phone);
            if (enabled) {
                SmsGatewayHelper.processPendingAsync(MainActivity.this);
            }
        }

        @JavascriptInterface
        public void requestSmsPermissions() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    boolean needSms = checkSelfPermission(Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED;
                    boolean needPhone = checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED;
                    if (needSms || needPhone) {
                        requestPermissions(
                                new String[]{Manifest.permission.SEND_SMS, Manifest.permission.READ_PHONE_STATE},
                                SMS_PERMISSION_REQUEST_CODE
                        );
                    }
                }
            });
        }

        @JavascriptInterface
        public void triggerSmsPollNow() {
            SmsGatewayHelper.processPendingAsync(MainActivity.this);
        }
    }
}
