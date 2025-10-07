import { Server as SocketIO } from "socket.io";
import { Server } from "http";
import { logger } from "./utils/logger";

let io: SocketIO;

// Função simplificada apenas para inicializar o Socket.IO, mas sem uso efetivo
export const initIO = (httpServer: Server): SocketIO => {
  io = new SocketIO(httpServer, {
    cors: {
      origin: process.env.FRONTEND_URL || "*"
    }
  });
  
  logger.info("Socket.IO inicializado (modo passivo, sem uso de eventos)");
  
  return io;
};

// Função mantida apenas para compatibilidade com código existente
export const getIO = (): SocketIO => {
  return io;
}; 