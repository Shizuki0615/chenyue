package com.mochi.shell;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.DownloadManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentValues;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

public class MainActivity extends Activity {
    private static final String APP_URL = "https://shizuki0615.github.io/chenyue/";
    private static final String MSG_CHANNEL = "mochi-msg";
    private static final int REQ_FILE = 1001;
    private static final int REQ_PERM = 1002;

    private WebView web;
    private ValueCallback<Uri[]> filePathCallback;
    private PermissionRequest pendingPermission;

    // #1703：后台通知的原生心跳——不开「后台保活」也收得到消息通知
    // 页面切到后台后，WebView 里的定时器会被系统节流/冻结，产生消息的定时器停摆＝没有消息
    // 可弹。壳这边不出任何声音（不抢音频焦点、不压低别的 App 的音乐），只在后台每 30 秒    // 叫醒页面跑一次统一心跳入口 window.__mochiShellBgTick()（device.js 里登记的那批
    // >=30s 周期回调）。开关由页面通过 MochiNative.bgNotifyWanted(bool) 同步。
    // #1711：节奏按作者选定调快——切后台 5 秒先叫一次，之后每 30 秒一次（原 15s + 45s）。
    // 真机诊断：45 秒档下 58 分钟后台只累计 34 次唤醒（≈1.7 分钟一次，息屏后被 ROM 拖慢），
    // 消息弹得偏晚。调快后单次叫醒成本不变（一次 evaluateJavascript + 几十个短检查）。
    private static final long BG_TICK_MS = 30000;
    private static final long BG_TICK_FIRST_MS = 5000; // 切后台 5 秒先补一拍：多数「切出去马上来消息」落在这段
    private volatile boolean bgTickOn = false;
    private volatile boolean wantNotify = false;
    private volatile boolean wantKeep = false;
    private volatile boolean uiAlive = false;   // #1712：Activity 是否还活着（进程存活但界面已销毁时不再空转）
    private int postedCount = 0;                // #1714：真投递到系统的通知条数
    private String lastNotifyErr = "";          // #1714：最近一次投递失败原因（空＝没失败过）
    private long tickTries = 0;      // #1713：循环触发了几次（不等页面回执）
    private long tickDone = 0;       // #1713：页面真的跑了并回了值几次
    private long tickLastAt = 0;     // 最近一次「页面真跑」的时刻
    private Handler bgHandler;

    // #1712：唤醒链不再跟着 Activity 生命周期起停。
    // 真机诊断（v8.89.9，后台 22.5 分钟）里只唤醒 5 次，而每次唤醒页面都执行了（5/5）——
    // 说明不是冻结，是「循环自己停了」：原来 onStart/onResume 会 removeCallbacks，某些 ROM 在
    // 后台仍会补发 resume/pause 序列（通知亮屏、解锁预览、分屏预览都会），一停就再也不回来。
    // 现在：只要本机记住「要收通知」且 Activity 还活着，循环就一直在；页面在前台时由
    // __mochiShellBgTick 自己返回 -1 空转（不做任何补跑），所以前台不浪费、也不会被误停。
    private boolean tickArmed = false;
    private void syncTicker() {
        try {
            bgHandler().removeCallbacks(bgTick);
            tickArmed = bgTickOn && uiAlive;
            if (tickArmed) bgHandler().postDelayed(bgTick, BG_TICK_FIRST_MS);
        } catch (Exception ignored) { tickArmed = false; }
    }

    // #1710：开关状态落本机（SharedPreferences）——真机诊断（v8.89.6，后台挂 8 分钟只唤醒 4 次）
    // 暴露出的真正断点：唤醒链全靠页面在「加载完成那一刻」用 bgNotifyWanted(true) 告诉壳，一旦
    // 页面在后台被系统重载（诊断单：后台终止累计 787 次）、或那一刻读到的存储值还是空的，壳这边
    // 就拿不到授权 ⇒ 定时器根本不会起步 ⇒ 后台一分钟都不再叫醒页面，消息全堆到回前台那一刻才
    // 补生成（用户看到的就是「一股脑弹出来」）。现在壳自己记住用户的意图：页面说过一次开，
    // 进程重建／页面重载都不再依赖它重新开口。
    private static final String PREF = "mochi-shell";
    private void prefPut(String k, boolean v) {
        try { getSharedPreferences(PREF, MODE_PRIVATE).edit().putBoolean(k, v).apply(); } catch (Exception ignored) {}
    }
    private boolean prefGet(String k) {
        try { return getSharedPreferences(PREF, MODE_PRIVATE).getBoolean(k, false); } catch (Exception e) { return false; }
    }
    // #1713：计数落本机——进程被重启后仍能看到「之前累计跑过多少」，否则一重载就看不出断没断
    private long prefGetLong(String k) {
        try { return getSharedPreferences(PREF, MODE_PRIVATE).getLong(k, 0L); } catch (Exception e) { return 0L; }
    }
    private void prefPutLong(String k, long v) {
        try { getSharedPreferences(PREF, MODE_PRIVATE).edit().putLong(k, v).apply(); } catch (Exception ignored) {}
    }
    // 本机记住的意图恢复（onCreate 调一次）：要通知就先把保进程的服务与唤醒链备好
    private void restoreWanted() {
        wantNotify = prefGet("notify");
        wantKeep = prefGet("keep");
        bgTickOn = wantNotify;
        if (wantNotify || wantKeep) syncRunService();
        syncTicker();   // #1712：意图到手就把循环备好（以前要等页面下一次开口）
    }

    // #1705：后台服务按需起停——「后台通知」或「后台保活」任一开着才需要它保进程；
    // 两个都关就停掉，通知栏那条常驻通知随之消失。
    private void syncRunService() {
        try {
            Intent svc = new Intent(this, KeepAliveService.class);
            if (wantNotify || wantKeep) {
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc);
                else startService(svc);
            } else {
                stopService(svc);
            }
        } catch (Exception ignored) {}
    }
    private final Runnable bgTick = new Runnable() {
        @Override
        public void run() {
            // #1713：把「循环有没有在跑」与「页面有没有真的跑」拆成两个计数——
            //   触发次数在涨、成功次数不涨 ＝ 渲染进程被冻结（要换防冻结手段）；
            //   触发次数都不涨 ＝ 进程/循环被系统停掉（要查服务与省电）。
            tickTries++;
            prefPutLong("tries", prefGetLong("tries") + 1);
            try {
                if (web != null) {
                    web.evaluateJavascript(
                            "(function(){try{return window.__mochiShellBgTick?window.__mochiShellBgTick():-1}catch(e){return -1}})()",
                            value -> {
                                try {
                                    String v = value == null ? "" : value.trim();
                                    if (!v.isEmpty() && !"-1".equals(v) && !"null".equals(v)) {
                                        tickDone++;
                                        tickLastAt = System.currentTimeMillis();
                                        prefPutLong("dones", prefGetLong("dones") + 1);
                                        prefPutLong("lastAt", tickLastAt);
                                    }
                                } catch (Exception ignored) {}
                            });
                }
            } catch (Exception ignored) {}
            if (tickArmed) {
                try { bgHandler().postDelayed(this, BG_TICK_MS); } catch (Exception ignored) { tickArmed = false; }
            }
        }
    };

    private Handler bgHandler() {
        if (bgHandler == null) bgHandler = new Handler(Looper.getMainLooper());
        return bgHandler;
    }

    private void stopBgTicker() {
        try { if (bgHandler != null) bgHandler.removeCallbacks(bgTick); } catch (Exception ignored) {}
        tickArmed = false;
    }

    // #1687：WebView 没有 Notification API，页面通知转原生
    private class NotifyBridge {
        @JavascriptInterface
        public void notify(String title, String body, String tag) {
            postNotification(title, body, tag);
        }

        @JavascriptInterface
        public String permission() {
            return "granted";
        }

        // #1703：页面把「后台通知」开关状态同步过来——开着才在后台叫醒页面，关掉立刻停（省电）
        @JavascriptInterface
        public void bgNotifyWanted(boolean on) {
            wantNotify = on;
            bgTickOn = on;
            prefPut("notify", on);   // #1710：壳自己记住，页面重载/进程重建后不必再问一次
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    syncRunService();
                    syncTicker();   // #1712：循环只跟着「意图」走，不再由生命周期开关
                }
            });
        }

        // #1705：网页侧「后台保活」开关也报进来——只为让后台服务跟着开关走（该起时起、该停时停），
        // 声音一概在网页里出，壳这边一行音频都不播。
        @JavascriptInterface
        public void keepAliveWanted(boolean on) {
            wantKeep = on;
            prefPut("keep", on);     // #1710：同上，落本机
            runOnUiThread(new Runnable() {
                @Override
                public void run() { syncRunService(); }
            });
        }

        // #1709：诊断出口——页面「诊断」页据此判断后台唤醒有没有真的落到 JS 上
        // （壳唤醒次数在涨、页面执行次数不涨＝渲染进程被内核冻住，属另一类修法）
        @JavascriptInterface
        public String bgTickStats() {
            String state = tickArmed ? "唤醒链=跑着" : (bgTickOn ? "唤醒链=已停" : "唤醒链=关");
            String svc = KeepAliveService.RUNNING ? "服务=跑着" : "服务=没跑";
            long totalTries = prefGetLong("tries"), totalDone = prefGetLong("dones");
            long last = prefGetLong("lastAt");
            String ago = last > 0 ? String.valueOf(Math.max(0, (System.currentTimeMillis() - last) / 1000)) : "?";
            return state + " · " + svc + " · 本进程 触发" + tickTries + "/成功" + tickDone +
                    " · 累计 触发" + totalTries + "/成功" + totalDone + " · 最近成功" + ago + "秒前";
        }

        // #1714：通知这一侧的系统读数——「站点说已发、屏幕上却没有」时，唯一能分开
        // 「系统把应用通知关了」「通道重要度不够不弹横幅」「权限被撤」的就是这几项。
        @JavascriptInterface
        public String notifyHealth() {
            StringBuilder sb = new StringBuilder();
            boolean granted = true;
            if (Build.VERSION.SDK_INT >= 33) {
                granted = checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
            }
            sb.append("权限=").append(granted ? "允许" : "被撤");
            try {
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                if (nm != null) {
                    if (Build.VERSION.SDK_INT >= 24) {
                        sb.append(" · 应用通知=").append(nm.areNotificationsEnabled() ? "开" : "关");
                    }
                    if (Build.VERSION.SDK_INT >= 26) {
                        NotificationChannel ch = nm.getNotificationChannel(MSG_CHANNEL);
                        if (ch == null) sb.append(" · 消息通道=未建");
                        else {
                            int imp = ch.getImportance();
                            sb.append(" · 消息通道重要度=").append(imp)
                              .append(imp >= 4 ? "(会弹横幅)" : "(<4＝只进通知栏，不弹横幅)")
                              .append(" · 声音=").append(ch.getSound() != null ? "有" : "无")
                              .append(" · 震动=").append(ch.shouldVibrate() ? "开" : "关");
                        }
                    }
                }
            } catch (Exception ignored) {}
            // #1715：夜里测试最常见的一条——勿扰/睡眠模式会把横幅压掉（通知照样进通知栏）。
            // 诊断里必须能一眼看到，否则「权限开、通道对、也真投递了」却看不见横幅就无从解释。
            try {
                int zen = android.provider.Settings.Global.getInt(getContentResolver(), "zen_mode", 0);
                sb.append(" · 勿扰=").append(zen == 0 ? "关" : ("开(zen=" + zen + ")"));
            } catch (Exception ignored) {}
            try {
                android.media.AudioManager am = (android.media.AudioManager) getSystemService(AUDIO_SERVICE);
                if (am != null) {
                    int rm = am.getRingerMode();
                    sb.append(" · 铃声=").append(rm == android.media.AudioManager.RINGER_MODE_SILENT ? "静音"
                            : (rm == android.media.AudioManager.RINGER_MODE_VIBRATE ? "震动" : "正常"));
                }
            } catch (Exception ignored) {}
            return sb.toString();
        }

        // #1714：投递计数 + 最近失败原因——与页面「通知闸门：已发N」对照：
        //   已发N 而在涨的「真投递」不涨 ＝ 根本没走到系统（壳侧异常/权限）；两个都涨而屏幕没有 ＝ 系统压住。
        @JavascriptInterface
        public String notifyDebug() {
            return "真投递=" + postedCount + "条" + (lastNotifyErr.isEmpty() ? " · 没失败过" : " · 最近失败=" + lastNotifyErr);
        }

        // #1690：状态栏电量跟随手机真实电量
        // #1706：充电标志改读系统粘性广播——原来的 BatteryManager.isCharging() + 属性读法在
        //   部分机型/时机上拿不到（CAPACITY 属性不支持时返回 Integer.MIN_VALUE，isCharging 也会
        //   给出 false），网页侧拿到非法值就直接不画，于是出现用户报的「充电时电池图标不再变绿、
        //   一直是黑的」。ACTION_BATTERY_CHANGED 的 sticky intent 是各版本/各厂商都最稳的一条。
        @JavascriptInterface
        public String battery() {
            try {
                Intent it = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
                if (it != null) {
                    int level = it.getIntExtra(android.os.BatteryManager.EXTRA_LEVEL, -1);
                    int scale = it.getIntExtra(android.os.BatteryManager.EXTRA_SCALE, -1);
                    int status = it.getIntExtra(android.os.BatteryManager.EXTRA_STATUS, -1);
                    int plugged = it.getIntExtra(android.os.BatteryManager.EXTRA_PLUGGED, 0);
                    boolean charging = status == android.os.BatteryManager.BATTERY_STATUS_CHARGING
                            || status == android.os.BatteryManager.BATTERY_STATUS_FULL
                            || plugged != 0;
                    if (level >= 0 && scale > 0) {
                        int pct = Math.round(level * 100f / scale);
                        return pct + "," + (charging ? "1" : "0");
                    }
                }
            } catch (Exception ignored) {}
            // 回退：原来的属性读法（sticky 广播拿不到时仍有值）
            try {
                android.os.BatteryManager bm = (android.os.BatteryManager) getSystemService(BATTERY_SERVICE);
                if (bm == null) return "";
                int p = bm.getIntProperty(android.os.BatteryManager.BATTERY_PROPERTY_CAPACITY);
                if (p < 0) return "";
                boolean charging = Build.VERSION.SDK_INT >= 23 && bm.isCharging();
                return p + "," + (charging ? "1" : "0");
            } catch (Exception e) {
                return "";
            }
        }

        // #1688：blob:/data: 下载（聊天记录导出、备份）转原生写 Downloads
        @JavascriptInterface
        public void saveFile(String name, String mime, String base64) {
            saveToDownloads(name, mime, base64);
        }

        // #1700：大文件分块保存（整包 base64 一次过桥会超 Binder 限制，备份几十 MB 必失败）
        private OutputStream pendingOut;
        private String pendingName;

        @JavascriptInterface
        public boolean saveFileBegin(String name, String mime) {
            try {
                String fileName = sanitizeName(name);
                String type = (mime == null || mime.isEmpty()) ? "application/octet-stream" : mime;
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues cv = new ContentValues();
                    cv.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
                    cv.put(MediaStore.MediaColumns.MIME_TYPE, type);
                    cv.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    if (uri == null) return false;
                    pendingOut = getContentResolver().openOutputStream(uri);
                } else {
                    File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                    if (!dir.exists()) dir.mkdirs();
                    pendingOut = new FileOutputStream(new File(dir, fileName));
                }
                pendingName = fileName;
                return pendingOut != null;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public void saveFileChunk(String base64) {
            try {
                if (pendingOut == null) return;
                pendingOut.write(Base64.decode(base64, Base64.DEFAULT));
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void saveFileEnd() {
            try {
                if (pendingOut != null) { pendingOut.flush(); pendingOut.close(); }
            } catch (Exception ignored) {}
            pendingOut = null;
            try {
                Toast.makeText(MainActivity.this, "已保存到 Download/" + (pendingName == null ? "" : pendingName), Toast.LENGTH_LONG).show();
            } catch (Exception ignored) {}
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
            postedCount++;   // #1714：真投递成功的条数（诊断与「已发」对照）
        } catch (Exception e) {
            // #1714：以前这里静默吞异常，「站点说已发、系统里什么都没有」就完全无线索；
            // 现在把最后一次失败原因记下来进诊断（权限/通道/字段非法都会在这里现形）。
            lastNotifyErr = (e.getClass().getSimpleName() + ":" + (e.getMessage() == null ? "" : e.getMessage()));
        }
    }

    private String sanitizeName(String name) {
        String fileName = (name == null || name.trim().isEmpty()) ? "mochi-export" : name.trim();
        return fileName.replace("/", "_").replace("\\", "_");
    }

    private void saveToDownloads(String name, String mime, String base64) {
        try {
            byte[] data = Base64.decode(base64, Base64.DEFAULT);
            String fileName = sanitizeName(name);
            String type = (mime == null || mime.isEmpty()) ? "application/octet-stream" : mime;

            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
                cv.put(MediaStore.MediaColumns.MIME_TYPE, type);
                cv.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                if (uri != null) {
                    OutputStream os = getContentResolver().openOutputStream(uri);
                    if (os != null) { os.write(data); os.close(); }
                }
            } else {
                File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (!dir.exists()) dir.mkdirs();
                File f = new File(dir, fileName);
                FileOutputStream fos = new FileOutputStream(f);
                fos.write(data);
                fos.close();
            }
            Toast.makeText(this, "已保存到 Download/" + fileName, Toast.LENGTH_LONG).show();
        } catch (Exception e) {
            Toast.makeText(this, "保存失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        prepareWindow();

        web = new WebView(this);
        web.setBackgroundColor(Color.WHITE);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setGeolocationEnabled(true);
        try { s.setOffscreenPreRaster(true); } catch (Exception ignored) {}

        // #1696：告诉系统这个 WebView 的渲染进程很重要，切后台也别回收（回收＝回来必重载）
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
            }
        } catch (Exception ignored) {}

        // #1692：壳里不再叠系统顶栏/手势条，交给页面自己的模拟状态栏
        hideSystemBars();
        web.setOverScrollMode(android.view.View.OVER_SCROLL_NEVER);
        web.setHorizontalScrollBarEnabled(false);

        web.addJavascriptInterface(new NotifyBridge(), "MochiNative");

        web.setWebChromeClient(new WebChromeClient() {
            // 相册 / 文件 / 相机（<input type=file> 与 capture）
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = callback;
                Intent intent = null;
                try { intent = params.createIntent(); } catch (Exception ignored) {}
                if (intent == null) {
                    intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }
                    String[] accept = params.getAcceptTypes();
                    if (accept != null && accept.length > 0) {
                        intent.putExtra(Intent.EXTRA_MIME_TYPES, accept);
                    }
                }
                try {
                    startActivityForResult(intent, REQ_FILE);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    Toast.makeText(MainActivity.this, "无法打开文件选择器", Toast.LENGTH_SHORT).show();
                    return false;
                }
            }

            // getUserMedia（摄像头/麦克风）
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                try {
                    boolean needCam = false, needMic = false;
                    for (String r : request.getResources()) {
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) needCam = true;
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) needMic = true;
                    }
                    boolean camOk = !needCam || checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
                    boolean micOk = !needMic || checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
                    if (camOk && micOk) {
                        request.grant(request.getResources());
                    } else {
                        pendingPermission = request;
                        java.util.ArrayList<String> perms = new java.util.ArrayList<>();
                        if (needCam) perms.add(Manifest.permission.CAMERA);
                        if (needMic) perms.add(Manifest.permission.RECORD_AUDIO);
                        requestPermissions(perms.toArray(new String[0]), REQ_PERM);
                    }
                } catch (Exception e) {
                    try { request.deny(); } catch (Exception ignored) {}
                }
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                callback.invoke(origin, true, false);
            }
        });

        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                view.postDelayed(() -> {
                    try { view.evaluateJavascript(NOTIFY_SHIM, null); } catch (Exception ignored) {}
                    try { view.evaluateJavascript(DOWNLOAD_SHIM, null); } catch (Exception ignored) {}
                }, 50);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                view.evaluateJavascript(NOTIFY_SHIM, null);
                view.evaluateJavascript(DOWNLOAD_SHIM, null);
            }
        });

        // http(s) 下载走系统 DownloadManager；blob/data 由 DOWNLOAD_SHIM 转原生
        web.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            try {
                if (url.startsWith("blob:") || url.startsWith("data:")) return;
                DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                req.setMimeType(mimeType);
                req.addRequestHeader("User-Agent", userAgent);
                req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS,
                        "mochi-" + System.currentTimeMillis());
                DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                if (dm != null) dm.enqueue(req);
                Toast.makeText(this, "开始下载…", Toast.LENGTH_SHORT).show();
            } catch (Exception ignored) {}
        });

        web.loadUrl(APP_URL);

        // #1707：取消左侧 32dp 的手势排除区。
        // 原 #1689 把左边缘「留给页面自己的侧滑（抽屉/返回）」，但页面侧并没有对应的左边缘
        // 手势实现——结果就是用户报的「右边能侧滑返回，左边滑了没反应」：那 32dp 里系统返回
        // 手势被排除掉，页面又不接。现在两侧都交还给系统：左/右边缘侧滑统一走 goBackInApp()。
        // （页面内浮层/子页的返回仍由 mochiNativeBack 的优先级链处理，语义不变。）

        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
            // #1714：权限没开时后台提醒一条都不会显示（系统静默丢弃），必须当面说清怎么开——
            // 之前这里只是弹一次系统框，用户点了「不允许」就再也看不到任何提示。
            Toast.makeText(this,
                    "通知权限没开：后台消息不会弹提醒。请到 设置 → 应用 → 辰光玥影 → 通知 → 允许",
                    Toast.LENGTH_LONG).show();
        }
        if (Build.VERSION.SDK_INT < 29
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, 3);
        }

        // #1705：后台服务不再无条件启动（它以前在 onCreate 里就起、还带一段循环音频＝用户
        // 「关了保活照样压低别的 App / 通知栏一直挂着保活条」的来源）。现在由页面按需开关：
        // 开「后台通知」或「后台保活」才起，两个都关＝服务停、通知消失、不出任何声音。

        askIgnoreBattery();
        uiAlive = true;       // #1712：界面在，唤醒链才有意义
        restoreWanted();   // #1710：先把本机记住的开关意图恢复（决定要不要备好保进程服务与唤醒链）
        setupBackGesture();
        // 每次启动明确显示壳版本，便于确认覆盖安装是否真的成功
        try {
            Toast.makeText(this, "壳 " + BuildConfig.SHELL_STAMP, Toast.LENGTH_LONG).show();
        } catch (Exception ignored) {}
    }

    // 真全屏：窗口背景白色、内容顶到状态栏/刘海下，再由 hideSystemBars 把系统栏藏掉
    private void prepareWindow() {
        try {
            getWindow().setFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN,
                    WindowManager.LayoutParams.FLAG_FULLSCREEN);
            getWindow().setBackgroundDrawable(new ColorDrawable(Color.WHITE));
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().setNavigationBarColor(Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= 28) {
                WindowManager.LayoutParams lp = getWindow().getAttributes();
                lp.layoutInDisplayCutoutMode =
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                getWindow().setAttributes(lp);
            }
            if (Build.VERSION.SDK_INT >= 30) {
                getWindow().setDecorFitsSystemWindows(false);
            }
        } catch (Exception ignored) {}
    }

    // 壳的返回键/侧滑统一走页面自己的返回逻辑（mochiNativeBack 返回 exit 才真退出）
    private void goBackInApp() {
        if (web == null) { finish(); return; }
        try {
            web.evaluateJavascript(
                    "(function(){try{if(window.mochiNativeBack)return window.mochiNativeBack();}catch(e){}return 'exit';})()",
                    value -> {
                        try {
                            String v = value == null ? "" : value.replace("\"", "");
                            if (v.isEmpty() || "exit".equals(v)) finish();
                        } catch (Exception ignored) {}
                    });
        } catch (Exception e) {
            finish();
        }
    }

    private void setupBackGesture() {
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                        android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                        () -> goBackInApp());
            } catch (Exception ignored) {}
        }
    }

    private void hideSystemBars() {
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                getWindow().setDecorFitsSystemWindows(false);
                android.view.WindowInsetsController c = getWindow().getInsetsController();
                if (c != null) {
                    c.hide(android.view.WindowInsets.Type.statusBars()
                            | android.view.WindowInsets.Type.navigationBars());
                    c.setSystemBarsBehavior(
                            android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                }
            } else {
                getWindow().getDecorView().setSystemUiVisibility(
                        android.view.View.SYSTEM_UI_FLAG_FULLSCREEN
                        | android.view.View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | android.view.View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | android.view.View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | android.view.View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | android.view.View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    private void askIgnoreBattery() {
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null && pm.isIgnoringBatteryOptimizations(getPackageName())) return;
            // #1708：先走「一键请求忽略电池优化」；部分 ROM 会拦这个隐式请求（SecurityException /
            // 没有对应 Activity），那时退回「电池优化列表」让用户自己把本应用设成不限制——否则
            // 拿不到豁免就进 Doze：息屏几分钟后 CPU 睡、后台定时器全停（＝用户报的「只有前几分钟
            // 会弹，后面就不弹」）。
            try {
                Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                i.setData(Uri.parse("package:" + getPackageName()));
                startActivity(i);
                return;
            } catch (Exception ignored) {}
            Intent list = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            list.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(list);
            Toast.makeText(this, "请把「辰光玥影」设为「不限制 / 允许后台活动」", Toast.LENGTH_LONG).show();
        } catch (Exception ignored) {}
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE) {
            if (filePathCallback == null) return;
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null) {
                try { result = WebChromeClient.FileChooserParams.parseResult(resultCode, data); } catch (Exception ignored) {}
            }
            filePathCallback.onReceiveValue(result);
            filePathCallback = null;
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_PERM && pendingPermission != null) {
            boolean ok = grantResults.length > 0;
            for (int g : grantResults) if (g != PackageManager.PERMISSION_GRANTED) ok = false;
            try {
                if (ok) pendingPermission.grant(pendingPermission.getResources());
                else pendingPermission.deny();
            } catch (Exception ignored) {}
            pendingPermission = null;
        }
    }

    @Override
    public void onBackPressed() {
        goBackInApp();
    }

    @Override
    protected void onStart() {
        super.onStart();
        // #1712：回到前台不再停唤醒链——循环由「意图」驱动，前台那几拍由页面侧返回 -1 空转。
        // （原 onStart/onResume 停循环的做法真机实锤会误停：后台期 ROM 补发 resume/pause 序列，
        //   一停就再也不回来＝后台 22 分钟只唤醒 5 次。）
    }

    @Override
    protected void onResume() {
        super.onResume();
        uiAlive = true;
        syncTicker();   // 首次建链/取消失败后的兜底（幂等）
    }

    @Override
    protected void onDestroy() {
        uiAlive = false;
        stopBgTicker();   // 界面真的没了才停（进程仍可由前台服务保活，但没人跑循环）
        if (web != null) {
            web.loadUrl("about:blank");
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    // 页面通知 shim：new Notification / showNotification → 原生
    private static final String NOTIFY_SHIM =
            "(function(){" +
            "window.__mochiShellNoAutoReload=1;" +
            "window.__mochiNoCeBox=1;" +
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

    // 下载 shim：a[download] + blob:/data: → 原生保存到 Downloads
    private static final String DOWNLOAD_SHIM =
            "(function(){" +
            "if(window.__mochiDownloadShim)return;window.__mochiDownloadShim=1;" +
            "function saveBlob(href,name){" +
            "try{fetch(href).then(function(r){return r.blob();}).then(function(b){" +
            "var fr=new FileReader();" +
            "fr.onload=function(){var s=String(fr.result);var i=s.indexOf(',');try{MochiNative.saveFile(name||'mochi-export',b.type||'',s.slice(i+1));}catch(e){}};" +
            "fr.readAsDataURL(b);" +
            "}).catch(function(){});}catch(e){}" +
            "}" +
            "var orig=HTMLAnchorElement.prototype.click;" +
            "HTMLAnchorElement.prototype.click=function(){" +
            "var href=this.href||'';var dl=this.getAttribute('download');" +
            "if(dl&&(href.indexOf('blob:')===0||href.indexOf('data:')===0)){saveBlob(href,dl);return;}" +
            "return orig.apply(this,arguments);" +
            "};" +
            "})();";
}
