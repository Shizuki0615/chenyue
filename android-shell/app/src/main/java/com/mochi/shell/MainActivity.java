package com.mochi.shell;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {
    private static final String APP_URL = "https://shizuki0615.github.io/chenyue/";
    private static final String MSG_CHANNEL = "mochi-msg";
    private WebView web;

    // #1687：WebView 没有 Notification API。页面里的 new Notification /
    // ServiceWorkerRegistration.showNotification 全部转给这个原生桥，由系统发通知。
    private class NotifyBridge {
        @JavascriptInterface
        public void notify(String title, String body, String tag) {
            postNotification(title, body, tag);
        }

        @JavascriptInterface
        public String permission() {
            return "granted";
        }
    }

    private void postNotification(String title, String body, String tag) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm == null) return;

            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel ch = new NotificationChannel(
                        MSG_CHANNEL, "消息通知", NotificationManager.IMPORTANCE_HIGH);
                ch.enableVibration(true);
                nm.createNotificationChannel(ch);
            }

            Intent open = new Intent(this, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(this, 0, open, flags);

            Notification.Builder nb = (Build.VERSION.SDK_INT >= 26)
                    ? new Notification.Builder(this, MSG_CHANNEL)
                    : new Notification.Builder(this);
            Notification n = nb
                    .setContentTitle(title == null || title.isEmpty() ? "辰光玥影" : title)
                    .setContentText(body == null ? "" : body)
                    .setStyle(new Notification.BigTextStyle().bigText(body == null ? "" : body))
                    .setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setAutoCancel(true)
                    .setContentIntent(pi)
                    .build();

            String t = (tag == null || tag.isEmpty()) ? null : tag;
            int id = (t == null) ? 1001 : t.hashCode();
            nm.notify(t, id, n);
        } catch (Exception ignored) {}
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        web = new WebView(this);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);

        web.addJavascriptInterface(new NotifyBridge(), "MochiNative");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                // 尽早注入，避免页面启动阶段把 Notification 判成「不支持」
                view.postDelayed(() -> {
                    try { view.evaluateJavascript(NOTIFY_SHIM, null); } catch (Exception ignored) {}
                }, 50);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                view.evaluateJavascript(NOTIFY_SHIM, null);
            }
        });

        web.loadUrl(APP_URL);

        // Android 13+ 通知权限（前台服务通知 + 消息通知都需要）
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }

        // 启动原生前台服务：常驻通知 + 静音循环 + WakeLock
        Intent svc = new Intent(this, KeepAliveService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc);
        else startService(svc);

        askIgnoreBattery();
    }

    private void askIgnoreBattery() {
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null && !pm.isIgnoringBatteryOptimizations(getPackageName())) {
                Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                i.setData(Uri.parse("package:" + getPackageName()));
                startActivity(i);
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    // 关键：不要调用 web.onPause() / pauseTimers()，否则切后台 JS 会被暂停
    @Override
    protected void onPause() {
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.loadUrl("about:blank");
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    // 注入到页面：伪造 Notification + showNotification，统一转原生桥
    private static final String NOTIFY_SHIM =
            "(function(){" +
            "if(window.__mochiNotifyShim)return;window.__mochiNotifyShim=1;" +
            "function post(t,o){try{MochiNative.notify(String(t||''),String((o&&o.body)||''),String((o&&o.tag)||''));}catch(e){}}" +
            "function FN(t,o){post(t,o);this.close=function(){};this.onclick=null;this.onerror=null;}" +
            "FN.permission='granted';" +
            "FN.requestPermission=function(cb){if(cb)cb('granted');return Promise.resolve('granted');};" +
            "try{Object.defineProperty(window,'Notification',{configurable:true,writable:true,value:FN});}catch(e){window.Notification=FN;}" +
            "try{if(window.ServiceWorkerRegistration&&ServiceWorkerRegistration.prototype){" +
            "ServiceWorkerRegistration.prototype.showNotification=function(t,o){post(t,o);return Promise.resolve();};" +
            "ServiceWorkerRegistration.prototype.getNotifications=function(){return Promise.resolve([]);};" +
            "}}catch(e){}" +
            "})();";
}
