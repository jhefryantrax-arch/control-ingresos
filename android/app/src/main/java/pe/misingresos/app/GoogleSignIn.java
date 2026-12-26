package pe.misingresos.app;

import android.app.Activity;

import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;

import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

/** Selector de cuentas de Google de Android. app.js cambia el token por una sesión de Firebase. */
final class GoogleSignIn {
    /** Cliente web del proyecto de Firebase (público). */
    private static final String WEB_CLIENT_ID =
            "446701803219-bu7ol49ml7sncrtakshk6q50osgsrlnn.apps.googleusercontent.com";

    interface Listener {
        /** Uno de los dos es null. */
        void onResult(String token, String error);
    }

    private GoogleSignIn() {}

    static void start(Activity activity, Listener listener) {
        GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(new GetSignInWithGoogleOption.Builder(WEB_CLIENT_ID).build())
                .build();
        CredentialManager.create(activity).getCredentialAsync(activity, request, null, activity::runOnUiThread,
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override
                    public void onResult(GetCredentialResponse response) {
                        Credential credential = response.getCredential();
                        if (GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                            listener.onResult(GoogleIdTokenCredential.createFrom(credential.getData()).getIdToken(), null);
                        } else {
                            listener.onResult(null, "error");
                        }
                    }

                    @Override
                    public void onError(GetCredentialException e) {
                        listener.onResult(null, codeOf(e));
                    }
                });
    }

    /** Para que Android vuelva a preguntar qué cuenta usar. */
    static void signOut(Activity activity) {
        CredentialManager.create(activity).clearCredentialStateAsync(new ClearCredentialStateRequest(), null,
                activity::runOnUiThread, new CredentialManagerCallback<Void, ClearCredentialException>() {
                    @Override
                    public void onResult(Void result) {}

                    @Override
                    public void onError(ClearCredentialException e) {}
                });
    }

    private static String codeOf(GetCredentialException e) {
        String message = String.valueOf(e.getMessage());
        // Paquete o SHA-1 sin registrar en Firebase
        if (message.contains("28444") || message.contains("[10]")) return "config";
        if (e instanceof GetCredentialCancellationException) return "cancel";
        if (e instanceof NoCredentialException) return "noaccount";
        return message.contains("[7]") ? "network" : "error";
    }
}
