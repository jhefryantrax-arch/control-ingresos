# APK de Mis Ingresos

GitHub Actions genera el APK (`.github/workflows/apk.yml`) con los mismos `index.html`, `app.js`, `styles.css` e `icons/` de la web. El archivo queda en **Releases**.

## Clave de firma

En **Settings → Secrets and variables → Actions** debe existir `ANDROID_KEY`, con el formato `clave:keystore-en-base64` (igual que en Mi Vehículo).

No subas la clave al repositorio. Si se pierde, no se podrá actualizar la app sin desinstalarla.

## Inicio de sesión con Google

Usa el proyecto de Firebase de Mi Vehículo (`mi-vehicul`). Los datos van a `usuarios/{uid}/ingresos`, ya cubiertos por las mismas reglas de Firestore y separados de `registros`.

Una sola vez, en Firebase → **Configuración del proyecto → Agregar app → Android**:

- Paquete: `pe.misingresos.app.v2`
- SHA-1: `A8:CD:86:CF:A6:64:FE:62:70:3E:5F:81:3D:6B:9A:F3:84:51:0A:A5`

No hace falta `google-services.json`: la app usa el ID de cliente web del proyecto (`GoogleSignIn.java`).

## PIN

Se guarda como hash con sal. Impide abrir la app, pero no cifra los datos. Si se olvida, se confirma con el bloqueo de pantalla del celular.

## Publicar una versión nueva

Cada cambio en `main` genera y publica un APK con número propio.

## Por qué cambia el identificador

El APK 1.0.0 (`pe.misingresos.app`) se firmó con otra clave. Esta versión usa `pe.misingresos.app.v2` para instalarse al lado sin borrar datos. Se pasan con un respaldo JSON y después se desinstala la anterior.

## Recordatorios: cómo se evitan los choques navegador / APK

- `app.js` calcula un único plan de avisos. Si existe `window.AndroidBridge` lo muestra Android (`Reminders.java`) y no se registra el service worker; si no, lo muestra el service worker.
- Cada aviso tiene un `id` por día, para no repetirlo.
- El interruptor no viaja en el respaldo JSON. La web y el APK guardan datos separados: actívalo solo en uno.

## Límites

- La alarma es inexacta: puede atrasarse unos minutos, o más si el celular ahorra batería.
- El plan cubre 30 días y se renueva cada vez que se abre la app.
- Si se fuerza la detención de la app, no hay avisos hasta volver a abrirla.
