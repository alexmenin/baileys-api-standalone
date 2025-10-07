import "dotenv/config";
import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import * as Sentry from "@sentry/node";
import "express-async-errors";
import { createServer } from "http";
import { logger } from "./utils/logger";
import { StartAllWhatsAppsSessions, performCompleteCleanup } from "./wbot";
import { initializeTempFileManager, stopTempFileManager } from './utils/tempFileManager';
import { initializeResourceCleanup } from "./utils/resourceCleanup";
import AppError from "./errors/AppError";
import routes from "./routes";
import "./database";

const app = express();

app.use(cors());
app.use(express.json());

// Sentry
if (process.env.SENTRY_DSN) {
  Sentry.init({ dsn: process.env.SENTRY_DSN });
  app.use(Sentry.Handlers.requestHandler());
}

// Rota de health check
app.get("/health", (req, res) => {
  return res.status(200).json({ status: "UP", timestamp: new Date().toISOString() });
});

// Rotas principais da API
app.use(routes);

// Erro Handler
app.use(async (err: Error, req: Request, res: Response, _: NextFunction) => {
  if (err instanceof AppError) {
    logger.error(err);
    return res.status(err.statusCode).json({ error: err.message });
  }

  logger.error(err);
  return res.status(500).json({ error: "Erro interno do servidor" });
});

// Sentry Error Handler
if (process.env.SENTRY_DSN) {
  app.use(Sentry.Handlers.errorHandler());
}

const server = createServer(app);

// Iniciar todas as sessões do WhatsApp
StartAllWhatsAppsSessions();

// Usar porta 8084 conforme solicitado
const port = process.env.PORT || 8084;
server.listen(port, () => {
  logger.info(`API Baileys rodando na porta ${port}`);
  logger.info(`URL: http://localhost:${port}`);
  logger.info("Authentication: Bearer Token (inclua no header)");
  logger.info("Token: 2t0ZpZlKZCDHuwEc32UrUGgL97bj16S98J4B9O5UMaycTBTF2FauoHmJG26z9tcZQeSwOaOHcdr6wAReKXC3yQVAFYptsojfTVZJujbVzJpiS8OAGs9SRIw9BD4v72ekt5zbECgWF4KHfYQ2OySG1YYMk9xlRDQRfFPjRyXzZbjCE28kgD8EjTF53OQd45d74tHuQgtBphOmOswbs6kzokq6ySOXP8lWGDtWj5CLO2t0YOMzd3LJy19qojdMdAVlouM3DTJRLojGbmMzxEw6rhtT0khBRPptYKXYpjZIdWHjbFbsPmdcb7hw5FFHLawteUTdfWYsbgCZUfAqzJeh6JqkeGx7QAGvyQae4sedV2aqI0TLZuoxtVVgsb9h3bVaPHkpkWwS0KDwyRdbSdt1VhDSo1mJfa4ZrZTsr9HX0KR0woCzWsgKfRC6S2qHaXOtFzZvJJGlRc6HioEqz1CWF6c2HkuAYgPE1QcvZGRUkXaxZkT4pPoGquxhuMwZY0Du");
  logger.info("Exemplos de endpoints:");
  logger.info("POST /whatsapp - Criar nova instância e obter QR code");
  logger.info("GET /whatsapp - Listar todas as instâncias");
  logger.info("GET /whatsapp/:id - Obter detalhes de uma instância");
  logger.info("POST /whatsapp/qrcode/:id - Gerar novo QR code");
  
  // **INICIALIZAR SISTEMAS DE LIMPEZA**
  initializeTempFileManager();
  logger.info('📁 Sistema de gerenciamento de arquivos temporários inicializado');
  
  initializeResourceCleanup();
  logger.info('🧹 Sistema de limpeza de recursos inicializado');
});

// **LISTENERS PARA SINAIS DO SISTEMA - LIMPEZA ANTES DO ENCERRAMENTO**
let isShuttingDown = false;

const gracefulShutdown = async (signal: string) => {
  if (isShuttingDown) {
    logger.warn(`⚠️ Sinal ${signal} recebido durante encerramento. Forçando saída...`);
    process.exit(1);
  }
  
  isShuttingDown = true;
  logger.info(`🛑 Sinal ${signal} recebido. Iniciando encerramento gracioso...`);
  
  try {
    // **MARCAR TODAS AS INSTÂNCIAS COMO DISCONNECTED ANTES DO ENCERRAMENTO**
    const { markAllInstancesAsDisconnected } = await import('./wbot');
    await markAllInstancesAsDisconnected();
    logger.info('🔌 Todas as instâncias marcadas como DISCONNECTED');
    
    // **PARAR SISTEMAS DE LIMPEZA**
    stopTempFileManager();
    logger.info('📁 Sistema de arquivos temporários parado');
    
    // Executar limpeza completa com timeout de 8 segundos
    await performCompleteCleanup(8000);
    
    // Fechar servidor HTTP
    server.close(() => {
      logger.info("🔌 Servidor HTTP fechado");
      process.exit(0);
    });
    
    // Timeout de segurança para forçar encerramento
    setTimeout(() => {
      logger.error("⏰ Timeout no encerramento gracioso. Forçando saída...");
      process.exit(1);
    }, 10000);
    
  } catch (error) {
    logger.error("❌ Erro durante encerramento gracioso:", error);
    process.exit(1);
  }
};

// **LISTENERS PARA SINAIS DE ENCERRAMENTO**
process.on('SIGTERM', () => {
  logger.info('📡 SIGTERM recebido - Iniciando encerramento gracioso...');
  gracefulShutdown('SIGTERM');
});

process.on('SIGINT', () => {
  logger.info('📡 SIGINT recebido - Iniciando encerramento gracioso...');
  gracefulShutdown('SIGINT');
});

// Tratar erros não capturados
process.on('uncaughtException', (error) => {
  logger.error('❌ Erro não capturado:', error);
  gracefulShutdown('uncaughtException');
});

process.on('unhandledRejection', (reason, promise) => {
  logger.error('❌ Promise rejeitada não tratada:', reason);
  gracefulShutdown('unhandledRejection');
});

logger.info("🛡️ Listeners de encerramento gracioso configurados");