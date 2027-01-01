package pe.misingresos.app;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

/** Avisos del panel de administrador. Con la app cerrada los muestra Android; con la app abierta, esta clase. */
public class NoticeService extends FirebaseMessagingService {
    @Override
    public void onMessageReceived(RemoteMessage message) {
        RemoteMessage.Notification notice = message.getNotification();
        if (notice == null || notice.getTitle() == null) return;
        Reminders.showNotice(this, notice.getTitle(), notice.getBody() == null ? "" : notice.getBody());
    }
}
