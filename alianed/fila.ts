/**
 * Puerta de AlianeD delante del servidor de HyperFrames (E · Edición).
 *
 * El servidor oficial (@hyperframes/producer) ya trae una fila FIFO y hace
 * un render a la vez (PRODUCER_MAX_CONCURRENT_RENDERS=1). Le faltan dos
 * frenos para que nadie lo sature, venga el pedido de Factory Video o de
 * Claude/Antigravity:
 *
 *   1. Tope de fila: si ya hay HYPERFRAMES_MAX_EN_FILA pedidos esperando,
 *      el nuevo se rechaza con 429 y Retry-After (el que llama reintenta).
 *   2. Tiempo máximo por pedido: todo render lleva maxRenderMs, como mucho
 *      HYPERFRAMES_MAX_RENDER_MS. Si pasa ese tiempo, el servidor lo corta.
 *
 * El servidor oficial escucha solo dentro del contenedor (127.0.0.1) y esta
 * puerta atiende en PRODUCER_PORT (9847), con el mismo token.
 */
import { timingSafeEqual } from "node:crypto";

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

export interface ConfigFila {
  token: string;
  puertoPublico: number;
  hostPublico: string;
  puertoInterno: number;
  maxEnFila: number;
  maxRenderMs: number;
  maxCuerpoBytes: number;
}

export function configDesdeEnv(): ConfigFila {
  const token = process.env.PRODUCER_AUTH_TOKEN?.trim() ?? "";
  if (token.length < 24) {
    throw new Error("PRODUCER_AUTH_TOKEN debe tener al menos 24 caracteres");
  }
  return {
    token,
    puertoPublico: entero("PRODUCER_PORT", 9847, 1),
    hostPublico: process.env.PRODUCER_HOST?.trim() || "0.0.0.0",
    puertoInterno: entero("HYPERFRAMES_PUERTO_INTERNO", 9850, 1),
    maxEnFila: entero("HYPERFRAMES_MAX_EN_FILA", 3, 0),
    maxRenderMs: entero("HYPERFRAMES_MAX_RENDER_MS", 10 * 60 * 1000, 1000),
    maxCuerpoBytes: entero("HYPERFRAMES_MAX_CUERPO_BYTES", 4 * 1024 * 1024, 1024),
  };
}

function tokenValido(cabecera: string | null, token: string): boolean {
  if (!cabecera?.startsWith("Bearer ")) return false;
  const dado = Buffer.from(cabecera.slice(7).trim());
  const esperado = Buffer.from(token);
  return dado.length === esperado.length && timingSafeEqual(dado, esperado);
}

function respuesta(estado: number, error: string, extra: Record<string, string> = {}): Response {
  return new RespuestaNativa(JSON.stringify({ success: false, error }), {
    status: estado,
    headers: { "content-type": "application/json", ...extra },
  });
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

type Fetch = (entrada: string, init?: RequestInit) => Promise<Response>;

/** Atiende un pedido: revisa token, fila y tiempo, y lo pasa al servidor interno. */
export function crearPuerta(cfg: ConfigFila, pasar: Fetch = fetch) {
  const base = `http://127.0.0.1:${cfg.puertoInterno}`;
  const auth = { authorization: `Bearer ${cfg.token}` };

  return async function atender(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const destino = `${base}${url.pathname}${url.search}`;

    if (url.pathname !== "/health" && !tokenValido(req.headers.get("authorization"), cfg.token)) {
      return respuesta(401, "Unauthorized");
    }

    const esRender =
      req.method === "POST" && (url.pathname === "/render" || url.pathname === "/render/stream");
    if (!esRender) {
      return pasar(destino, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        redirect: "manual",
      });
    }

    const largo = Number(req.headers.get("content-length") ?? "0");
    if (largo > cfg.maxCuerpoBytes) return respuesta(413, "El pedido es demasiado grande");
    const texto = await req.text();
    if (Buffer.byteLength(texto) > cfg.maxCuerpoBytes)
      return respuesta(413, "El pedido es demasiado grande");

    let cuerpo: unknown;
    try {
      cuerpo = JSON.parse(texto);
    } catch {
      return respuesta(400, "El cuerpo debe ser JSON");
    }
    if (!cuerpo || typeof cuerpo !== "object" || Array.isArray(cuerpo)) {
      return respuesta(400, "El cuerpo debe ser un objeto JSON");
    }

    const fila = await pasar(`${base}/render/queue`, { headers: auth });
    if (!fila.ok) return respuesta(503, "No se pudo leer la fila de renders");
    const estado = (await fila.json()) as { queuedRenders?: number; activeRenders?: number };
    const esperando = estado.queuedRenders ?? 0;
    const ocupado = (estado.activeRenders ?? 0) > 0;
    if (ocupado && esperando >= cfg.maxEnFila) {
      return respuesta(429, `Fila llena: ${esperando} renders esperando. Reintenta más tarde.`, {
        "retry-after": "60",
      });
    }

    const headers = new CabecerasNativas(req.headers);
    headers.set("content-type", "application/json");
    headers.delete("content-length");
    return pasar(destino, {
      method: "POST",
      headers,
      body: JSON.stringify(limitarTiempo(cuerpo as Record<string, unknown>, cfg.maxRenderMs)),
    });
  };
}

if (import.meta.main) {
  const cfg = configDesdeEnv();
  const { startServer } = await import("../packages/producer/dist/public-server.js");
  startServer({ port: cfg.puertoInterno, hostname: "127.0.0.1", authToken: cfg.token });
  Bun.serve({
    port: cfg.puertoPublico,
    hostname: cfg.hostPublico,
    idleTimeout: 0, // los renders largos no se cortan por inactividad; el tope es maxRenderMs
    maxRequestBodySize: cfg.maxCuerpoBytes,
    fetch: crearPuerta(cfg),
  });
  console.log(
    `[alianed] puerta en ${cfg.hostPublico}:${cfg.puertoPublico} → 127.0.0.1:${cfg.puertoInterno}` +
      ` · fila máx ${cfg.maxEnFila} · render máx ${cfg.maxRenderMs} ms`,
  );
}
