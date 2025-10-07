import { exec } from "child_process";
import fs from "fs";
import path from "path";
import { logger } from "./logger";
import { createTempFile, registerTempFile, removeTempFile, getTempDir } from "./tempFileManager";

// Configuração FFmpeg
const FFMPEG_CMD = "ffmpeg"; // Assumindo que ffmpeg está no PATH

/**
 * Converte áudio para o formato exigido pelo Baileys
 * Formato: OGG com codec libopus, 1 canal (mono), flags específicas
 * 
 * @param inputPath Caminho do arquivo de áudio original
 * @returns Promise<string> Caminho do arquivo convertido
 */
export const convertAudioToBaileysFormat = async (inputPath: string): Promise<string> => {
  return new Promise((resolve, reject) => {
    // Validar arquivo de entrada
    if (!fs.existsSync(inputPath)) {
      reject(new Error(`Arquivo de entrada não encontrado: ${inputPath}`));
      return;
    }

    // Gerar arquivo de saída no diretório de áudio convertido
    const outputPath = createTempFile('CONVERTED', '.ogg');

    // Comando FFmpeg seguindo EXATAMENTE os requisitos do Baileys
    const ffmpegCommand = [
      FFMPEG_CMD,
      `-i "${inputPath}"`,           // Arquivo de entrada
      `-avoid_negative_ts make_zero`, // Flag exigida pelo Baileys
      `-ac 1`,                       // 1 canal (mono) - exigido pelo Baileys
      `-c:a libopus`,               // Codec libopus - exigido pelo Baileys
      `-b:a 32k`,                   // Bitrate otimizado para WhatsApp
      `-ar 16000`,                  // Sample rate otimizado
      `-y`,                         // Sobrescrever arquivo se existir
      `"${outputPath}"`             // Arquivo de saída
    ].join(' ');

    logger.info(`[AudioConverter] Convertendo áudio para formato Baileys:`);
    logger.info(`[AudioConverter] - Entrada: ${inputPath}`);
    logger.info(`[AudioConverter] - Saída: ${outputPath}`);
    logger.info(`[AudioConverter] - Comando: ${ffmpegCommand}`);

    exec(ffmpegCommand, (error, stdout, stderr) => {
      if (error) {
        logger.error(`[AudioConverter] Erro na conversão: ${error.message}`);
        logger.error(`[AudioConverter] stderr: ${stderr}`);
        reject(new Error(`Falha na conversão de áudio: ${error.message}`));
        return;
      }

      // Verificar se o arquivo foi criado
      if (!fs.existsSync(outputPath)) {
        reject(new Error(`Arquivo convertido não foi criado: ${outputPath}`));
        return;
      }

      // Verificar tamanho do arquivo
      const stats = fs.statSync(outputPath);
      if (stats.size === 0) {
        fs.unlinkSync(outputPath); // Remover arquivo vazio
        reject(new Error("Arquivo convertido está vazio"));
        return;
      }

      // Registrar arquivo para limpeza automática
      const fileId = registerTempFile(outputPath, 'converted', path.basename(inputPath));
      
      logger.info(`[AudioConverter] ✅ Conversão bem-sucedida!`);
      logger.info(`[AudioConverter] - Arquivo convertido: ${outputPath}`);
      logger.info(`[AudioConverter] - Tamanho: ${stats.size} bytes`);
      logger.info(`[AudioConverter] - Formato: OGG com codec libopus, 1 canal`);
      logger.info(`[AudioConverter] - ID de rastreamento: ${fileId}`);

      resolve(outputPath);
    });
  });
};

/**
 * Converte áudio especificamente para audio-record-site
 * Mantém compatibilidade com o sistema existente
 */
export const convertAudioRecordSite = async (inputPath: string): Promise<string> => {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(inputPath)) {
      reject(new Error(`Arquivo de entrada não encontrado: ${inputPath}`));
      return;
    }

    // Gerar arquivo de saída no diretório de áudio convertido
    const outputPath = createTempFile('CONVERTED', '.ogg');

    // Comando otimizado para gravações de voz
    const ffmpegCommand = [
      FFMPEG_CMD,
      `-i "${inputPath}"`,
      `-avoid_negative_ts make_zero`,
      `-ac 1`,                    // Mono
      `-c:a libopus`,            // Codec libopus
      `-b:a 24k`,                // Bitrate menor para voz
      `-ar 16000`,               // Sample rate para voz
      `-application voip`,        // Otimização para VoIP
      `-y`,
      `"${outputPath}"`
    ].join(' ');

    logger.info(`[AudioConverter] Convertendo audio-record-site: ${inputPath} → ${outputPath}`);

    exec(ffmpegCommand, (error, stdout, stderr) => {
      if (error) {
        logger.error(`[AudioConverter] Erro na conversão audio-record-site: ${error.message}`);
        reject(new Error(`Falha na conversão: ${error.message}`));
        return;
      }

      if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) {
        reject(new Error("Conversão resultou em arquivo inválido"));
        return;
      }

      // Registrar arquivo para limpeza automática
      const fileId = registerTempFile(outputPath, 'converted', path.basename(inputPath));
      
      logger.info(`[AudioConverter] ✅ Audio-record-site convertido: ${outputPath}`);
      logger.info(`[AudioConverter] - ID de rastreamento: ${fileId}`);
      resolve(outputPath);
    });
  });
};

/**
 * Detecta se é um arquivo audio-record-site
 */
export const isAudioRecordSite = (filename: string): boolean => {
  return filename.includes("audio-record-site");
};

/**
 * Obter mimetype correto para áudio convertido pelo Baileys
 */
export const getBaileysMimetype = (): string => {
  return "audio/ogg; codecs=opus";
};

/**
 * Cleanup de arquivos temporários de áudio (compatibilidade)
 * @deprecated Use removeTempFile() com fileId para melhor rastreamento
 */
export const cleanupTempAudio = (filePaths: string[]): void => {
  filePaths.forEach(filePath => {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        logger.debug(`[AudioConverter] Arquivo temporário removido: ${filePath}`);
      }
    } catch (error) {
      logger.warn(`[AudioConverter] Erro ao remover arquivo temporário ${filePath}: ${(error as Error).message}`);
    }
  });
};

/**
 * Cleanup otimizado usando o sistema de gerenciamento
 */
export const cleanupTempAudioById = (fileIds: string[]): void => {
  fileIds.forEach(fileId => {
    if (fileId) {
      removeTempFile(fileId);
    }
  });
};