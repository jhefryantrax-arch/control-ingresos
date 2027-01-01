package pe.misingresos.app;

import android.app.Activity;
import android.app.KeyguardManager;
import android.app.backup.BackupManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

public class MainActivity extends Activity {
    private static final int REQ_CREATE_DOC = 1001;
    private static final int REQ_OPEN_BACKUP = 1002;
    private static final int REQ_FILE_CHOOSER = 1003;
    private static final int REQ_NOTIFICATIONS = 1004;
    private static final int REQ_DEVICE_LOCK = 1007;
    private static final int MAX_BACKUP_CHARS = 5_000_000;
    /** Mismo origen que Mi Vehículo: Firebase necesita una dirección https, no file://. */
    private static final String APP_URL = "https://localhost/assets/www/";
    private static final String BACKUP_FILE = "ingresos_backup.json";
    private static final String PREFS_NAME = "ingresos_prefs";
    private static final String PREFS_BACKUP_KEY = "backup_json";

    private FrameLayout rootLayout;
    private WebView webView;
    private ValueCallback<Uri[]> fileChooserCallback;
    private String pendingSaveContent;
    private PinStore pin;
    /** La app abrió un selector o pantalla propia: volver de ahí no exige el PIN. */
    private boolean inOwnScreen;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        pin = new PinStore(this);
        hideFromRecents();

        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(Color.parseColor("#21163F")); // igual que la animación de apertura

        webView = new WebView(this);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");
        WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
                .setDomain("localhost")
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assets.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (url.toString().startsWith(APP_URL)) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (RuntimeException ignored) {
                    // No hay app para abrir el enlace
                }
                return true;
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileChooserCallback != null) fileChooserCallback.onReceiveValue(null);
                fileChooserCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), REQ_FILE_CHOOSER);
                    return true;
                } catch (RuntimeException e) {
                    fileChooserCallback = null;
                    toast("No se encontró un selector de archivos");
                    return false;
                }
            }
        });

        if (Build.VERSION.SDK_INT >= 30) {
            rootLayout.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            });
        } else {
            rootLayout.setFitsSystemWindows(true);
        }

        rootLayout.addView(webView);
        setContentView(rootLayout);
        webView.loadUrl(APP_URL + "index.html");
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (!inOwnScreen && pin.isEnabled()) callJs("__androidLock", "");
    }

    @Override
    public void startActivityForResult(Intent intent, int requestCode, Bundle options) {
        super.startActivityForResult(intent, requestCode, options);
        if (requestCode >= 0) inOwnScreen = true;
    }

    /** Con PIN activo, la vista de apps recientes no muestra los datos. */
    private void hideFromRecents() {
        boolean hide = pin.isEnabled();
        if (Build.VERSION.SDK_INT >= 33) {
            setRecentsScreenshotEnabled(!hide);
        } else if (hide) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        }
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript(
                "(function(){ return (window.__androidBack && window.__androidBack()) ? '1' : '0'; })()",
                result -> {
                    if (!"\"1\"".equals(result)) closeApp();
                });
    }

    private void closeApp() {
        super.onBackPressed();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        inOwnScreen = false;
        if (requestCode == REQ_DEVICE_LOCK) {
            if (resultCode == RESULT_OK) {
                pin.clear();
                hideFromRecents();
            }
            callJs("__onPinForgot", resultCode == RESULT_OK ? "'ok'" : "'cancel'");
            return;
        }
        Uri uri = resultCode == RESULT_OK && data != null ? data.getData() : null;

        if (requestCode == REQ_FILE_CHOOSER) {
            if (fileChooserCallback != null) {
                fileChooserCallback.onReceiveValue(uri == null ? null : new Uri[]{uri});
                fileChooserCallback = null;
            }
        } else if (requestCode == REQ_CREATE_DOC) {
            if (uri != null && pendingSaveContent != null) {
                try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                    if (out == null) throw new IOException("Sin acceso al archivo");
                    out.write(pendingSaveContent.getBytes(StandardCharsets.UTF_8));
                    out.flush();
                    notifyJsToast("Archivo guardado correctamente");
                } catch (IOException | RuntimeException e) {
                    notifyJsToast("No se pudo guardar el archivo");
                }
            }
            pendingSaveContent = null;
        } else if (requestCode == REQ_OPEN_BACKUP && uri != null) {
            try (InputStream in = getContentResolver().openInputStream(uri)) {
                if (in == null) throw new IOException("Sin acceso al archivo");
                callJs("__onAndroidBackupLoaded", JSONObject.quote(readStreamUtf8(in)));
            } catch (IOException | RuntimeException e) {
                notifyJsToast("No se pudo leer el archivo");
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIFICATIONS) sendNotificationPermission();
    }

    private void sendNotificationPermission() {
        callJs("__onNotificationPermission",
                String.valueOf(Reminders.manager(this).areNotificationsEnabled()));
    }

    /** Llama a window.[function] con un argumento que ya es un literal JavaScript. */
    private void callJs(String function, String argument) {
        runOnUiThread(() -> {
            if (webView == null) return;
            webView.evaluateJavascript(
                    "window." + function + " && window." + function + "(" + argument + ");", null);
        });
    }

    private void notifyJsToast(String message) {
        callJs("__androidToast", JSONObject.quote(message));
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }

    // Copia espejo de los datos, incluida en la copia de seguridad de Google
    private void writeMirrorBackup(String json) {
        try (FileOutputStream out = new FileOutputStream(new File(getFilesDir(), BACKUP_FILE), false)) {
            out.write(json.getBytes(StandardCharsets.UTF_8));
            out.flush();
        } catch (IOException ignored) {
            // Queda la copia de SharedPreferences
        }
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit().putString(PREFS_BACKUP_KEY, json).apply();
        BackupManager.dataChanged(getPackageName());
    }

    private String readMirrorBackup() {
        File file = new File(getFilesDir(), BACKUP_FILE);
        if (file.length() > 0) {
            try (FileInputStream in = new FileInputStream(file)) {
                return readStreamUtf8(in);
            } catch (IOException ignored) {
                // Se intenta con SharedPreferences
            }
        }
        return getSharedPreferences(PREFS_NAME, MODE_PRIVATE).getString(PREFS_BACKUP_KEY, "");
    }

    private static String readStreamUtf8(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int read;
        while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
        return out.toString(StandardCharsets.UTF_8.name());
    }

    private class AndroidBridge {
        @JavascriptInterface
        public boolean isAndroidApp() {
            return true;
        }

        @JavascriptInterface
        public String appVersion() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (PackageManager.NameNotFoundException e) {
                return "";
            }
        }

        @JavascriptInterface
        public void saveBackup(String json) {
            if (json != null && json.length() <= MAX_BACKUP_CHARS) writeMirrorBackup(json);
        }

        @JavascriptInterface
        public String loadBackup() {
            return readMirrorBackup();
        }

        @JavascriptInterface
        public void saveFile(String filename, String content, String mime) {
            if (content == null) return;
            String name = filename == null || filename.isEmpty() ? "respaldo-ingresos.json" : filename;
            // "text/csv;charset=utf-8;" -> "text/csv"
            String type = mime == null || mime.isEmpty() ? "application/octet-stream" : mime.split(";")[0];
            runOnUiThread(() -> {
                pendingSaveContent = content;
                try {
                    startActivityForResult(new Intent(Intent.ACTION_CREATE_DOCUMENT)
                            .addCategory(Intent.CATEGORY_OPENABLE)
                            .setType(type)
                            .putExtra(Intent.EXTRA_TITLE, name), REQ_CREATE_DOC);
                } catch (RuntimeException e) {
                    pendingSaveContent = null;
                    toast("No se encontró una app para guardar archivos");
                }
            });
        }

        @JavascriptInterface
        public void openBackupFile() {
            runOnUiThread(() -> {
                try {
                    startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT)
                            .addCategory(Intent.CATEGORY_OPENABLE)
                            .setType("*/*")
                            .putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                                    "application/json", "text/plain", "application/octet-stream"}), REQ_OPEN_BACKUP);
                } catch (RuntimeException e) {
                    toast("No se encontró una app para abrir archivos");
                }
            });
        }

        @JavascriptInterface
        public void setSystemTheme(boolean dark) {
            runOnUiThread(() -> {
                int background = Color.parseColor(dark ? "#0b1117" : "#f3f5f8");
                Window window = getWindow();
                rootLayout.setBackgroundColor(background);
                window.setStatusBarColor(background);
                window.setNavigationBarColor(Color.parseColor(dark ? "#131b24" : "#ffffff"));
                View decor = window.getDecorView();
                int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                if (Build.VERSION.SDK_INT >= 26) light |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                int flags = decor.getSystemUiVisibility();
                decor.setSystemUiVisibility(dark ? flags & ~light : flags | light);
            });
        }

        // --- Cuenta de Google ---
        @JavascriptInterface
        public void googleSignIn() {
            runOnUiThread(() -> {
                inOwnScreen = true;
                GoogleSignIn.start(MainActivity.this, (token, error) -> {
                    inOwnScreen = false;
                    callJs("__onGoogleToken", "{token:" + (token == null ? "null" : JSONObject.quote(token))
                            + ",error:" + (error == null ? "null" : JSONObject.quote(error)) + "}");
                });
            });
        }

        @JavascriptInterface
        public void googleSignOut() {
            runOnUiThread(() -> GoogleSignIn.signOut(MainActivity.this));
        }

        // --- PIN ---
        @JavascriptInterface
        public boolean pinEnabled() {
            return pin.isEnabled();
        }

        @JavascriptInterface
        public int pinCheck(String value) {
            return pin.check(value);
        }

        @JavascriptInterface
        public boolean pinSet(String current, String value) {
            boolean saved = pin.set(current, value);
            runOnUiThread(MainActivity.this::hideFromRecents);
            return saved;
        }

        @JavascriptInterface
        public void pinRemove(String current) {
            if (pin.check(current) == 0) pin.clear();
            runOnUiThread(MainActivity.this::hideFromRecents);
        }

        /** Recuperación: el usuario confirma con el bloqueo de pantalla de su celular. */
        @JavascriptInterface
        public void pinForgot() {
            runOnUiThread(() -> {
                KeyguardManager keyguard = (KeyguardManager) getSystemService(KEYGUARD_SERVICE);
                Intent confirm = keyguard.createConfirmDeviceCredentialIntent(
                        "Mis Ingresos", "Confirma que eres tú para crear un PIN nuevo");
                if (confirm == null) callJs("__onPinForgot", "'unavailable'");
                else startActivityForResult(confirm, REQ_DEVICE_LOCK);
            });
        }

        // --- Recordatorios ---
        @JavascriptInterface
        public void syncReminders(String planJson) {
            Reminders.sync(getApplicationContext(), planJson);
        }

        @JavascriptInterface
        public void setNoticeTopics(String topicsJson) {
            NoticeTopics.set(getApplicationContext(), topicsJson);
        }

        @JavascriptInterface
        public boolean notificationsAllowed() {
            return Reminders.manager(MainActivity.this).areNotificationsEnabled();
        }

        @JavascriptInterface
        public void requestNotifications() {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= 33) {
                    requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_NOTIFICATIONS);
                } else {
                    sendNotificationPermission();
                }
            });
        }

        @JavascriptInterface
        public void openNotificationSettings() {
            Intent intent;
            if (Build.VERSION.SDK_INT >= 26) {
                intent = new Intent("android.settings.APP_NOTIFICATION_SETTINGS")
                        .putExtra("android.provider.extra.APP_PACKAGE", getPackageName());
            } else {
                intent = new Intent("android.settings.APPLICATION_DETAILS_SETTINGS",
                        Uri.parse("package:" + getPackageName()));
            }
            startActivity(intent);
        }

        @JavascriptInterface
        public void testReminder(String title, String body) {
            Reminders.show(MainActivity.this, "test", title, body);
        }
    }
}
