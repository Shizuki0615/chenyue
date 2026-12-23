package com.mochi.shell;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

// #1705：壳的后台服务＝「保进程别被系统回收」，与声音彻底解耦。
// 背景（作者直派「我要把保活开关关了就是想要不影响别的 App，结果关了还是会压低别人音量 /
// 通知栏一直挂着保活条」）：本服务此前在 onCreate 里无条件起一个循环 MediaPlayer（1 秒静音样本），
// 两个后果都落在用户身上——
//   ① MediaPlayer.create() 是「用默认属性先 prepare 再 start」，之后再 setAudioAttributes 对
//      已分配的输出流无效，那串声音实际上挂在 MUSIC 流上＝在系统眼里本站「正在放媒体」，
//      于是别的 App 的音乐被压低/忽大忽小（与网页侧 #1489/#1695 治的那堵墙同一根因，只是这次
//      发生在原生侧，网页开关关不掉它）；
//   ② 前台服务通知写的是「辰光玥影 后台保活」＋媒体图标，用户关掉保活开关后它照样天天挂着。
// 现在：一行音频都不播（要出声只有网页里的保活音频/音乐，网页开关关了就是真的静音），
// 通知改成如实的「后台运行」；本服务只在页面要它时才起（页面开「后台通知」或「后台保活」），
// 两个开关都关＝服务停止、通知消失、零占用。
public class KeepAliveService extends Service {
    private static final String CHANNEL_ID = "mochi-run";
    // #1713：诊断用——服务在不在跑，是「进程被系统冻结/杀掉」与「唤醒循环自己停了」的分水岭
    public static volatile boolean RUNNING = false;
    public static volatile long STARTED_AT = 0;
    private PowerManager.WakeLock wakeLock;

    @Override
    public void onCreate() {
        super.onCreate();
        RUNNING = true;
        STARTED_AT = System.currentTimeMillis();

        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                NotificationChannel ch = new NotificationChannel(
                        CHANNEL_ID, "后台运行", NotificationManager.IMPORTANCE_LOW);
                // 静默：不响铃、不震动、不亮屏——这条只表示「进程还在，消息提醒有效」
                ch.setSound(null, null);
                ch.enableVibration(false);
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
        }

        Notification.Builder nb = (Build.VERSION.SDK_INT >= 26)
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        Notification n = nb
                .setContentTitle("辰光玥影 后台运行")
                .setSubText("壳 " + BuildConfig.SHELL_STAMP)
                .setContentText("新消息会在这里提醒你")
                .setSmallIcon(android.R.drawable.ic_dialog_email)
                .setOngoing(true)
                .build();

        // #1713：类型选 specialUse（本服务不播媒体，只是「后台定时检查消息」）；任一类型被系统
        // 拒绝时逐级降级，绝不让 startForeground 抛异常把服务当场带死（服务一死＝进程可被冻结、
        // 唤醒链全停，正是「挂后台根本没用」的形态）。
        boolean fgOk = false;
        if (Build.VERSION.SDK_INT >= 34) {
            try {
                startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
                fgOk = true;
            } catch (Exception ignored) {}
        }
        if (!fgOk && Build.VERSION.SDK_INT >= 29) {
            try {
                startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
                fgOk = true;
            } catch (Exception ignored) {}
        }
        if (!fgOk) {
            try { startForeground(1, n); } catch (Exception ignored) {}
        }

        // 唤醒锁：后台那 30 秒一次的页面唤醒（MainActivity 的 Handler 循环）需要 CPU 不睡，
        // 否则锁屏/Doze 后定时器停摆＝消息不产生、通知不弹。只锁 CPU，不碰屏幕与音频。
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Mochi:run");
                wakeLock.setReferenceCounted(false);
                wakeLock.acquire();
            }
        } catch (Exception ignored) {}
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        RUNNING = false;
        try {
            if (wakeLock != null) {
                wakeLock.release();
                wakeLock = null;
            }
        } catch (Exception ignored) {}
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
