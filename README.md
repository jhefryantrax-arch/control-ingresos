# Control de Ingresos — PWA Instalable

Aplicación web progresiva (PWA) **100 % autocontenida y offline** para registrar ingresos diarios en calendario, ver sumas semanales del mes, meses del año, ingreso anual y movimientos `+` / `−`. Incluye una agenda de próximos cobros / pagos con avisos de vencimiento.

## Archivos incluidos

- `index.html` — Estructura principal y metadatos PWA (Android / iOS).
- `styles.css` — Estilos responsivos (claro/oscuro, *safe-area* y barra inferior móvil) sin CDNs externos.
- `app.js` — Lógica, cálculos en tiempo real, `localStorage`, exportación CSV/JSON, prompt de instalación y registro del Service Worker.
- `manifest.webmanifest` — Manifiesto instalable con iconos estándar y *maskable*.
- `sw.js` — Service Worker para caché offline y actualización limpia de versiones.
- `icons/` — Iconos PNG (`192x192`, `512x512`, `maskable`, `apple-touch-icon` `180x180`).

## Cómo publicarla gratis para instalarla en tu celular

Para que el celular permita instalarla como app y activar el modo sin conexión, necesita servirse por **HTTPS**. Las opciones más rápidas son:

1. **Netlify Drop (la más fácil, 1 minuto):**
   Entra a [app.netlify.com/drop](https://app.netlify.com/drop), arrastra la carpeta `control-ingresos-pwa` y abre el enlace `https://...netlify.app` desde tu celular.
2. **GitHub Pages:**
   Sube estos archivos a un repositorio, ve a **Settings → Pages** y elige la rama `main` (carpeta `/root`).
3. **Cloudflare Pages o Vercel:**
   No requiere comando de compilación (`build`), la carpeta raíz se publica tal cual.

## Cómo instalarla en tu celular

- **Android (Chrome / Edge):** abre la URL publicada y pulsa el botón **Instalar** (o menú `⋮` → **Instalar app** / **Añadir a pantalla principal**).
- **iPhone / iPad (Safari):** abre la URL publicada, toca **Compartir** → **Añadir a pantalla de inicio** → **Añadir**.

## Probar en computadora

```bash
cd control-ingresos-pwa
python3 -m http.server 8080
```

Luego abre `http://localhost:8080` (`localhost` también permite probar el Service Worker y la instalación).

## Animación de apertura

Se ve en el APK y en la web instalada (`#splash` en `index.html`). Dura unos 2,8 s y se adelanta tocando la pantalla.

## Recordatorios

- **Ingresos del día** (20:00): solo si ese día no registraste ingresos.
- **Agenda, cada día desde 3 días antes** (09:00): "En 3 días vence tu recibo Claro", "Mañana vence...", "Hoy es el último día para pagar...".
- **Agenda, después del vencimiento y cada día hasta completarlo** (09:00): "Tienes una deuda pendiente: Claro".

En el navegador, con la app cerrada, los avisos **no están garantizados**. En el APK los programa Android; ver [`android/README.md`](android/README.md).

## Respaldo de datos

Los datos se guardan **solo en tu dispositivo** mediante `localStorage`. Usa **Datos → Guardar respaldo JSON** periódicamente si vas a cambiar de celular o borrar los datos del navegador.
