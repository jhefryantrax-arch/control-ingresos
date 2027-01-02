package pe.misingresos.app;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import android.service.notification.StatusBarNotification;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Guarda el plan que calcula app.js, programa la siguiente alarma y muestra los avisos. */
final class Reminders {
    private static final String CHANNEL_ID = "recordatorios";
    /** Avisos del panel de administrador. El mismo nombre está en el manifiesto y en el envío. */
    private static final String NOTICE_CHANNEL_ID = "avisos";
    /** Firebase usa este prefijo en los avisos que muestra por su cuenta. */
    private static final String NOTICE_TAG = "FCM-";
    private static final String PREFS = "reminders_prefs";
    private static final String KEY_PLAN = "plan";
    private static final String KEY_LAST = "last";
    /** Tras un reinicio, no mostrar avisos con más de 12 horas de atraso. */
    private static final long MAX_DELAY_MS = 12L * 60 * 60 * 1000;
    private static final long JUST_DUE_MS = 2L * 60 * 60 * 1000;

    private Reminders() {}

    /**
     * Reemplaza el plan completo. Se llama con la app abierta: lo vencido hace rato se da por visto, pero
     * lo que acaba de tocar y aún no salió se muestra, para que abrir la app a esa hora no se lo trague.
     */
    static synchronized void sync(Context context, String planJson) {
        try {
            new JSONArray(planJson);
        } catch (JSONException e) {
            return;
        }
        long now = System.currentTimeMillis();
        long from = Math.max(prefs(context).getLong(KEY_LAST, now), now - JUST_DUE_MS);
        prefs(context).edit()
                .putString(KEY_PLAN, planJson)
                .putLong(KEY_LAST, now)
                .apply();
        // Solo se quitan los recordatorios: los avisos del panel se quedan hasta que los cierren
        for (StatusBarNotification shown : manager(context).getActiveNotifications()) {
            String tag = shown.getTag();
            if (tag == null || !tag.startsWith(NOTICE_TAG)) manager(context).cancel(tag, shown.getId());
        }
        showBetween(context, from, now);
        scheduleNext(context);
    }

    /** Muestra lo que ya toca y programa lo siguiente. La llama ReminderReceiver. */
    static synchronized void showDueAndReschedule(Context context) {
        long now = System.currentTimeMillis();
        long from = Math.max(prefs(context).getLong(KEY_LAST, now), now - MAX_DELAY_MS);
        showBetween(context, from, now);
        prefs(context).edit().putLong(KEY_LAST, now).apply();
        scheduleNext(context);
    }

    private static void showBetween(Context context, long from, long now) {
        JSONArray plan = plan(context);
        for (int i = 0; i < plan.length(); i++) {
            JSONObject item = plan.optJSONObject(i);
            if (item == null) continue;
            long at = item.optLong("at");
            if (at > from && at <= now) {
                show(context, item.optString("id"), item.optString("title"), item.optString("body"));
            }
        }
    }

    private static void scheduleNext(Context context) {
        long now = System.currentTimeMillis();
        long next = Long.MAX_VALUE;
        JSONArray plan = plan(context);
        for (int i = 0; i < plan.length(); i++) {
            JSONObject item = plan.optJSONObject(i);
            if (item == null) continue;
            long at = item.optLong("at");
            if (at > now && at < next) next = at;
        }
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        PendingIntent alarm = PendingIntent.getBroadcast(context, 0,
                new Intent(context, ReminderReceiver.class),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        if (next == Long.MAX_VALUE) {
            alarms.cancel(alarm);
        } else if (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()) {
            alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, alarm);
        } else {
            // Sin permiso de hora exacta puede llegar con varios minutos de atraso
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, alarm);
        }
    }

    static void show(Context context, String tag, String title, String body) {
        if (Build.VERSION.SDK_INT >= 26) {
            manager(context).createNotificationChannel(new NotificationChannel(
                    CHANNEL_ID, "Recordatorios", NotificationManager.IMPORTANCE_DEFAULT));
        }
        post(context, CHANNEL_ID, tag, title, body);
    }

    static void createNoticeChannel(Context context) {
        if (Build.VERSION.SDK_INT >= 26) {
            manager(context).createNotificationChannel(new NotificationChannel(
                    NOTICE_CHANNEL_ID, "Avisos", NotificationManager.IMPORTANCE_HIGH));
        }
    }

    static void showNotice(Context context, String title, String body) {
        createNoticeChannel(context);
        post(context, NOTICE_CHANNEL_ID, NOTICE_TAG + System.currentTimeMillis(), title, body);
    }

    private static void post(Context context, String channel, String tag, String title, String body) {
        NotificationManager manager = manager(context);
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            builder = new Notification.Builder(context, channel);
        } else {
            builder = new Notification.Builder(context);
        }
        Intent open = new Intent(context, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(context, 1, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        manager.notify(tag, 1, builder
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(tap)
                .setAutoCancel(true)
                .build());
    }

    static NotificationManager manager(Context context) {
        return (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static JSONArray plan(Context context) {
        try {
            return new JSONArray(prefs(context).getString(KEY_PLAN, "[]"));
        } catch (JSONException e) {
            return new JSONArray();
        }
    }
}
