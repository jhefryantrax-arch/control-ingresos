package pe.misingresos.app;

import android.content.Context;
import android.content.SharedPreferences;

import com.google.firebase.messaging.FirebaseMessaging;

import org.json.JSONArray;
import org.json.JSONException;

import java.util.HashSet;
import java.util.Set;

/** Suscribe el celular a los avisos del panel: los de la app y los de la persona que inició sesión. */
final class NoticeTopics {
    private static final String PREFS = "notice_prefs";
    private static final String KEY_TOPICS = "topics";

    private NoticeTopics() {}

    static synchronized void set(Context context, String topicsJson) {
        Set<String> wanted = new HashSet<>();
        try {
            JSONArray list = new JSONArray(topicsJson);
            for (int i = 0; i < list.length(); i++) wanted.add(list.getString(i));
        } catch (JSONException e) {
            return;
        }
        FirebaseMessaging messaging;
        try {
            messaging = FirebaseMessaging.getInstance();
        } catch (RuntimeException e) {
            return; // Falta google_app_id: la app funciona igual, sin notificaciones del panel
        }
        Reminders.createNoticeChannel(context);
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        for (String topic : prefs.getStringSet(KEY_TOPICS, new HashSet<>())) {
            if (!wanted.contains(topic)) messaging.unsubscribeFromTopic(topic);
        }
        for (String topic : wanted) messaging.subscribeToTopic(topic);
        prefs.edit().putStringSet(KEY_TOPICS, wanted).apply();
    }
}
