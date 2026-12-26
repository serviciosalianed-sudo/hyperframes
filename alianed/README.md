# AlianeD · E-edicion-hyperframes

Carpeta propia de AlianeD dentro del fork de HyperFrames. No toca el código de HeyGen, así que el fork se puede
poner al día con el original sin choques. Construye, **desde este repositorio**, el servidor de render de
HyperFrames (HTML → MP4) para la etapa **E (Edición)** de Filmy Flow. Lo llama el `render-worker` de Factory Video
por la red interna de Dokploy; no tiene dominio ni puerto público. Es un motor aparte: se actualiza o se reinicia
sin tocar Factory Video, y otras líneas de producción pueden usarlo también.

## Desplegar en Dokploy

1. Crear una app **Compose** con el repo `serviciosalianed-sudo/hyperframes`, rama `main`.
2. Ruta del compose: `alianed/docker-compose.yml`.
3. En sus variables, poner `HYPERFRAMES_TOKEN` (texto largo y aleatorio, `openssl rand -hex 32`).
4. Desplegar **sin dominio**. La primera vez tarda (instala dependencias y compila HyperFrames).
5. En las variables de Factory Video poner `HYPERFRAMES_URL=http://hyperframes:9847` y el mismo `HYPERFRAMES_TOKEN`,
   y redesplegar. En los registros del render-worker debe salir «HyperFrames configurado».

## Poner al día con HeyGen

Sincronizar `main` con `heygen-com/hyperframes` (sin forzar), leer el diff y redesplegar. La carpeta `alianed/` no
existe en el original, así que no choca.

## API (la usa el render-worker)

- `GET /health` → `{"status":"ok"}` (sin token).
- `POST /render` con `Authorization: Bearer <token>` y `{"html": "<!doctype html>…", "quality": "draft|standard|high"}`
  → `{"success":true,"outputUrl":"/outputs/<id>", …}`.
- `GET /outputs/<id>` con el mismo token → el MP4 (caduca a los 15 min).

## Seguridad

- Versiones fijadas: el código de este repo, Bun 1.4.4, Chrome Headless Shell y FFmpeg con sha256 (amd64);
  Playwright 1.61.1 en arm64.
- Telemetría apagada. No se usa el MCP remoto de HeyGen.
- Token obligatorio en todo menos `/health`. Sin token responde 401.
- La página renderizada no puede llamar a direcciones internas (`PRODUCER_RESTRICT_PAGE_NETWORK=true`).
- Corre como usuario sin privilegios, sin capacidades extra, con 4 GB de RAM y un render a la vez.

Basado en `packages/gcp-cloud-run/Dockerfile` de HeyGen (Apache 2.0).

## Fila y tiempo máximo (para que no se sature)

El contenedor arranca `alianed/fila.ts`: una puerta delante del servidor oficial.

- **Un render a la vez** (`HYPERFRAMES_RENDERS_A_LA_VEZ=1`); los demás esperan en fila, en orden de llegada.
- **Tope de fila** (`HYPERFRAMES_MAX_EN_FILA=3`): si ya hay 3 esperando, el pedido nuevo recibe `429` con `Retry-After: 60`. Quien llama (Factory Video o Claude) reintenta más tarde.
- **Tiempo máximo por render** (`HYPERFRAMES_MAX_RENDER_MS=600000`, 10 min): todo pedido lleva `maxRenderMs` como mucho ese valor; si pasa, el servidor lo corta.
- El token se revisa en la puerta; `/health` queda abierto para el chequeo de salud.
- `GET /render/queue` (con token) dice cuántos hay trabajando y esperando.

Las tres variables se pueden cambiar en Dokploy sin tocar el código.

## Memoria, CPU y volumen

- `HYPERFRAMES_MEMORIA` (por defecto `4g`): tope de RAM del contenedor. Según la RAM del servidor: 8 GB → `3g`,
  16 GB → `4g`, 32 GB o más → `6g`. Si un render se queda sin memoria, el contenedor se reinicia solo y el pedido falla.
- `HYPERFRAMES_CPUS` (por defecto `2`): núcleos que puede usar.
- Volumen `hf-renders`: guarda el MP4 hasta que Factory Video lo descarga; se borra solo a los 15 minutos. Los
  proyectos que llegan por HTML son temporales y no necesitan volumen.
- No se monta caché: Chrome y ffmpeg ya vienen dentro de la imagen.

## Una clave por quien llama

- `HYPERFRAMES_TOKEN`: la clave principal, obligatoria. Sigue funcionando igual que antes.
- `HYPERFRAMES_TOKEN_FV` (opcional): clave solo para Factory Video. En el render-worker se pone en su
  variable `HYPERFRAMES_TOKEN`.
- `HYPERFRAMES_TOKEN_AGENTES` (opcional): clave para Claude, Antigravity u otro agente.

Todas comparten la misma fila. Cada clave guarda sus videos en su carpeta del volumen (`/data/renders/fv`,
`/data/renders/agentes`, `/data/renders/principal`), que se vacía sola a los 15 minutos. `GET /alianed/metricas`,
con cualquier clave válida, dice cuántos renders pidió, terminó, falló o se rechazaron por fila llena cada una
(se reinicia al reiniciar el contenedor). Los registros dicen el nombre de la clave, nunca su valor.
