import { sendError } from '@paymentsim/http';
import { createProxyMiddleware } from 'http-proxy-middleware';

/**
 * Bu header'lar SADECE gateway tarafından servislere eklenir.
 * Kafe bunları kendisi gönderirse siliyoruz; yoksa biri "x-merchant-id: başkasının-id'si"
 * yazarak kendini başka bir kafe gibi gösterebilirdi.
 */
const INTERNAL_HEADERS = ['x-internal-token', 'x-merchant-id'];

/**
 * Gelen isteği arkadaki bir servise ileten (proxy) middleware oluşturur.
 *
 *   kafe → POST /v1/merchants → gateway → POST /merchants → account-service
 *
 * Gateway isteğin gövdesini OKUMAZ, olduğu gibi akıtır (stream). Bu yüzden gateway'de
 * express.json() kullanmıyoruz: gövdeyi okusaydık, proxy'ye iletecek bir şey kalmazdı.
 */
export function createServiceProxy({ target, serviceName, internalToken, logger }) {
  return createProxyMiddleware({
    target,
    changeOrigin: true, // Host header'ını hedef servise göre ayarla
    xfwd: true, // X-Forwarded-For: servis, isteğin asıl kimden geldiğini görebilsin

    // "/v1/merchants" → "/merchants" (servisler /v1'i bilmez; versiyonlama gateway'in işi)
    pathRewrite: (_path, req) => req.originalUrl.replace(/^\/v1/, ''),

    on: {
      proxyReq: (proxyReq, req) => {
        // 1) Kafenin gönderdiği sahte iç header'ları sil
        for (const header of INTERNAL_HEADERS) proxyReq.removeHeader(header);

        // 2) API key doğrulandıysa (requireApiKey çalıştıysa) kimliği BİZ ekleyelim.
        //    Token, servise "bu x-merchant-id'ye güvenebilirsin, gateway'den geliyor" der.
        if (req.merchantId) {
          proxyReq.setHeader('x-internal-token', internalToken);
          proxyReq.setHeader('x-merchant-id', req.merchantId);
        }
      },

      // Servis kapalıysa / cevap vermiyorsa: kafeye 502 Bad Gateway
      error: (err, req, res) => {
        logger.error({ err: err.message, service: serviceName }, `${serviceName} erişilemiyor`);
        sendError(res, 502, 'service_unavailable', 'Servis şu anda kullanılamıyor');
      },
    },
  });
}
