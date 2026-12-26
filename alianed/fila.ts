/**
 * Puerta de AlianeD delante del servidor de HyperFrames (E · Edición).
 *
 * El servidor oficial (@hyperframes/producer) ya trae una fila FIFO y hace
 * un render a la vez (PRODUCER_MAX_CONCURRENT_RENDERS=1). Esta puerta suma:
 *
 *   1. Tope de fila: si ya hay HYPERFRAMES_MAX_EN_FILA pedidos esperando,
 *      el nuevo se rechaza con 429 y Retry-After (el que llama reintenta).
 *   2. Tiempo máximo por pedido: todo render lleva maxRenderMs, como mucho
 *      HYPERFRAMES_MAX_RENDER_MS. Si pasa ese tiempo, el servidor lo corta.
 *   3. Varias claves con nombre: la principal (HYPERFRAMES_TOKEN) y, si se
 *      ponen, HYPERFRAMES_TOKEN_FV (Factory Video) y HYPERFRAMES_TOKEN_AGENTES
 *      (Claude, Antigravity). Todas comparten la misma fila.
 *   4. Cuentas por clave en GET /alianed/metricas (con cualquier clave válida)
 *      y una carpeta de salida por clave dentro del volumen de renders, que
 *      se limpia sola pasado HYPERFRAMES_TTL_MS.
 *
 * El servidor oficial escucha solo dentro del contenedor (127.0.0.1) y esta
 * puerta atiende en PRODUCER_PORT (9847). Los valores de las claves nunca
 * se escriben en los registros: solo su nombre.
 */
import { randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

// El servidor oficial usa @hono/node-server, que cambia el Response global por uno
// propio que Bun.serve no acepta. Por eso se guardan los nativos antes de cargarlo
// y el servidor se importa más abajo, solo al arrancar.
const RespuestaNativa = globalThis.Response;
const CabecerasNativas = globalThis.Headers;

function entero(nombre: string, porDefecto: number, minimo: number): number {
  const crudo = process.env[nombre]?.trim();
  if (!crudo) return porDefecto;
  const valor = Number(crudo);
  if (!Number.isInteger(valor) || valor < minimo) {
    throw new Error(`${nombre} debe ser un número entero mayor o igual a ${minimo}`);
  }
  return valor;
}

export interface Clave {
  nombre: string;
  valor: string;
}

export interface ConfigFila {
  /** Clave con la que la puerta habla con el servidor interno. */
  token: string;
  claves: Clave[];
  puertoPublico: number;
  hostPublico: string;
  puertoInterno: number;
  maxEnFila: number;
  maxRenderMs: number;
  maxCuerpoBytes: number;
  /** Carpeta de renders; null = el servidor elige el nombre (sin carpeta por clave). */
  carpetaRenders: string | null;
  ttlMs: number;
}

const CLAVES_EXTRA: Array<[variable: string, nombre: string]> = [
  ["HYPERFRAMES_TOKEN_FV", "fv"],
  ["HYPERFRAMES_TOKEN_AGENTES", "agentes"],
];

export function clavesDesdeEnv(env: NodeJS.ProcessEnv): Clave[] {
  const principal = env.PRODUCER_AUTH_TOKEN?.trim() ?? "";
  if (principal.length < 24) {
    throw new Error("PRODUCER_AUTH_TOKEN debe tener al menos 24 caracteres");
  }
  const claves: Clave[] = [{ nombre: "principal", valor: principal }];
  for (const [variable, nombre] of CLAVES_EXTRA) {
    const valor = env[variable]?.trim();
    if (!valor) continue;
    if (valor.length < 24) throw new Error(`${variable} debe tener al menos 24 caracteres`);
    if (claves.some((c) => c.valor === valor)) {
      throw new Error(`${variable} debe ser distinta de las otras claves`);
    }
    claves.push({ nombre, valor });
  }
  return claves;
}

export function configDesdeEnv(env: NodeJS.ProcessEnv = process.env): ConfigFila {
  const claves = clavesDesdeEnv(env);
  return {
    token: claves[0]!.valor,
    claves,
    puertoPublico: entero("PRODUCER_PORT", 9847, 1),
    hostPublico: env.PRODUCER_HOST?.trim() || "0.0.0.0",
    puertoInterno: entero("HYPERFRAMES_PUERTO_INTERNO", 9850, 1),
    maxEnFila: entero("HYPERFRAMES_MAX_EN_FILA", 3, 0),
    maxRenderMs: entero("HYPERFRAMES_MAX_RENDER_MS", 10 * 60 * 1000, 1000),
    maxCuerpoBytes: entero("HYPERFRAMES_MAX_CUERPO_BYTES", 4 * 1024 * 1024, 1024),
    carpetaRenders: env.PRODUCER_RENDERS_DIR?.trim() || null,
    ttlMs: entero("PRODUCER_OUTPUT_ARTIFACT_TTL_MS", 15 * 60 * 1000, 1000),
  };
}

function igual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Devuelve el nombre de la clave que trae el pedido, o null si no vale. */
export function claveDelPedido(cabecera: string | null, claves: Clave[]): string | null {
  if (!cabecera?.startsWith("Bearer ")) return null;
  const dado = cabecera.slice(7).trim();
  let encontrada: string | null = null;
  for (const c of claves) if (igual(dado, c.valor)) encontrada = c.nombre; // sin cortar antes
  return encontrada;
}

function json(estado: number, cuerpo: unknown, extra: Record<string, string> = {}): Response {
  return new RespuestaNativa(JSON.stringify(cuerpo), {
    status: estado,
    headers: { "content-type": "application/json", ...extra },
  });
}

function respuesta(estado: number, error: string, extra: Record<string, string> = {}): Response {
  return json(estado, { success: false, error }, extra);
}

/** Ajusta maxRenderMs: si falta, es 0 o pasa del tope, queda en el tope. */
export function limitarTiempo(
  cuerpo: Record<string, unknown>,
  tope: number,
): Record<string, unknown> {
  const pedido = cuerpo.maxRenderMs;
  const valido = typeof pedido === "number" && Number.isInteger(pedido) && pedido > 0;
  return { ...cuerpo, maxRenderMs: valido ? Math.min(pedido, tope) : tope };
}

export interface Cuenta {
  pedidos: number;
  terminados: number;
  fallidos: number;
  rechazadosFila: number;
  msTotal: number;
}

const cuentaVacia = (): Cuenta => ({
  pedidos: 0,
  terminados: 0,
  fallidos: 0,
  rechazadosFila: 0,
  msTotal: 0,
});

/** Carpeta de salida de una clave, creada solo para la cuenta del servidor. */
export function carpetaDeClave(base: string, nombre: string): string {
  const carpeta = join(base, nombre);
  mkdirSync(carpeta, { recursive: true, mode: 0o700 });
  return carpeta;
}

/** Borra los MP4 de las carpetas por clave que pasaron el tiempo de vida. */
export function limpiarViejos(base: string, nombres: string[], ttlMs: number, ahora = Date.now()) {
  let borrados = 0;
  for (const nombre of nombres) {
    const carpeta = join(base, nombre);
    let archivos: string[] = [];
    try {
      archivos = readdirSync(carpeta);
    } catch {
      continue;
    }
    for (const archivo of archivos) {
      const ruta = join(carpeta, archivo);
      try {
        if (ahora - statSync(ruta).mtimeMs > ttlMs) {
          rmSync(ruta, { force: true });
          borrados++;
        }
      } catch {
        // otro proceso lo borró antes
      }
    }
  }
  return borrados;
}

type Fetch = (entrada: string, init?: RequestInit) => Promise<Response>;

/** Atiende un pedido: revisa clave, fila y tiempo, y lo pasa al servidor interno. */
export function crearPuerta(
  cfg: ConfigFila,
  pasar: Fetch = fetch,
  registrar: (linea: string) => void = console.log,
) {
  const base = `http://127.0.0.1:${cfg.puertoInterno}`;
  const auth = `Bearer ${cfg.token}`;
  const cuentas = new Map<string, Cuenta>(cfg.claves.map((c) => [c.nombre, cuentaVacia()]));
  const desde = new Date().toISOString();

  async function atender(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const destino = `${base}${url.pathname}${url.search}`;

    if (url.pathname === "/health") {
      return pasar(destino, { method: req.method });
    }

    const nombre = claveDelPedido(req.headers.get("authorization"), cfg.claves);
    if (!nombre) return respuesta(401, "Unauthorized");
    const cabeceras = new CabecerasNativas(req.headers);
    cabeceras.set("authorization", auth);

    if (req.method === "GET" && url.pathname === "/alianed/metricas") {
      return json(200, { desde, porClave: Object.fromEntries(cuentas) });
    }

    const esRender =
      req.method === "POST" && (url.pathname === "/render" || url.pathname === "/render/stream");
    if (!esRender) {
      return pasar(destino, {
        method: req.method,
        headers: cabeceras,
        body: req.body,
        redirect: "manual",
      });
    }

    const cuenta = cuentas.get(nombre)!;
    const largo = Number(req.headers.get("content-length") ?? "0");
    if (largo > cfg.maxCuerpoBytes) return respuesta(413, "El pedido es demasiado grande");
    const texto = await req.text();
    if (Buffer.byteLength(texto) > cfg.maxCuerpoBytes) {
      return respuesta(413, "El pedido es demasiado grande");
    }

    let cuerpo: unknown;
    try {
      cuerpo = JSON.parse(texto);
    } catch {
      return respuesta(400, "El cuerpo debe ser JSON");
    }
    if (!cuerpo || typeof cuerpo !== "object" || Array.isArray(cuerpo)) {
      return respuesta(400, "El cuerpo debe ser un objeto JSON");
    }

    const fila = await pasar(`${base}/render/queue`, { headers: { authorization: auth } });
    if (!fila.ok) return respuesta(503, "No se pudo leer la fila de renders");
    const estado = (await fila.json()) as { queuedRenders?: number; activeRenders?: number };
    const esperando = estado.queuedRenders ?? 0;
    const ocupado = (estado.activeRenders ?? 0) > 0;
    if (ocupado && esperando >= cfg.maxEnFila) {
      cuenta.rechazadosFila++;
      registrar(`[alianed] clave=${nombre} rechazado: fila llena (${esperando} esperando)`);
      return respuesta(429, `Fila llena: ${esperando} renders esperando. Reintenta más tarde.`, {
        "retry-after": "60",
      });
    }

    // Quien llama no elige ruta de salida: cada clave escribe en su carpeta.
    const limpio = limitarTiempo(cuerpo as Record<string, unknown>, cfg.maxRenderMs);
    delete limpio.output;
    delete limpio.outputPath;
    if (cfg.carpetaRenders) {
      limpio.outputPath = join(carpetaDeClave(cfg.carpetaRenders, nombre), `${randomUUID()}.mp4`);
    }

    cabeceras.set("content-type", "application/json");
    cabeceras.delete("content-length");
    cuenta.pedidos++;
    const inicio = Date.now();
    const r = await pasar(destino, {
      method: "POST",
      headers: cabeceras,
      body: JSON.stringify(limpio),
    });
    const ms = Date.now() - inicio;
    if (url.pathname === "/render") {
      if (r.ok) cuenta.terminados++;
      else cuenta.fallidos++;
      cuenta.msTotal += ms;
      registrar(
        `[alianed] clave=${nombre} render ${r.ok ? "ok" : `falló ${r.status}`} en ${ms} ms`,
      );
    } else {
      registrar(`[alianed] clave=${nombre} render por stream iniciado (${r.status})`);
    }
    return r;
  }

  return Object.assign(atender, { cuentas });
}

if (import.meta.main) {
  const cfg = configDesdeEnv();
  const { startServer } = await import("../packages/producer/dist/public-server.js");
  startServer({ port: cfg.puertoInterno, hostname: "127.0.0.1", authToken: cfg.token });
  const nombres = cfg.claves.map((c) => c.nombre);
  if (cfg.carpetaRenders) {
    for (const n of nombres) carpetaDeClave(cfg.carpetaRenders, n);
    const base = cfg.carpetaRenders;
    setInterval(() => limpiarViejos(base, nombres, cfg.ttlMs), 60_000).unref();
  }
  Bun.serve({
    port: cfg.puertoPublico,
    hostname: cfg.hostPublico,
    idleTimeout: 0, // los renders largos no se cortan por inactividad; el tope es maxRenderMs
    maxRequestBodySize: cfg.maxCuerpoBytes,
    fetch: crearPuerta(cfg),
  });
  console.log(
    `[alianed] puerta en ${cfg.hostPublico}:${cfg.puertoPublico} → 127.0.0.1:${cfg.puertoInterno}` +
      ` · claves: ${nombres.join(", ")} · fila máx ${cfg.maxEnFila} · render máx ${cfg.maxRenderMs} ms`,
  );
}
