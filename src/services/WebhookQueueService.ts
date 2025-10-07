import Redis from 'ioredis';
import { logger } from '../utils/logger';
import axios from 'axios';

interface WebhookJob {
  id: string;
  instanceId: number;
  event: string;
  data: any;
  url: string;
  retries: number;
  maxRetries: number;
  createdAt: number;
}

class WebhookQueueService {
  private redis: Redis;
  private isProcessing = false;
  private processingInterval: NodeJS.Timeout | null = null;
  private readonly QUEUE_KEY = 'webhook_queue';
  private readonly PROCESSING_KEY = 'webhook_processing';
  private readonly MAX_RETRIES = 3;
  private readonly RETRY_DELAY = 5000; // 5 segundos
  private readonly PROCESSING_INTERVAL = 1000; // 1 segundo
  private readonly MAX_CONCURRENT_JOBS = 5;

  constructor() {
    this.redis = new Redis(process.env.REDIS_URI || 'redis://:15995123@localhost:6379');
    this.startProcessing();
  }

  /**
   * Adiciona um webhook à fila para processamento assíncrono
   */
  async enqueueWebhook(
    instanceId: number,
    event: string,
    data: any,
    url: string
  ): Promise<void> {
    try {
      const job: WebhookJob = {
        id: `${instanceId}_${event}_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        instanceId,
        event,
        data,
        url,
        retries: 0,
        maxRetries: this.MAX_RETRIES,
        createdAt: Date.now()
      };

      await this.redis.lpush(this.QUEUE_KEY, JSON.stringify(job));
      logger.debug(`Webhook enqueued: ${job.id}`, { instanceId, event });
    } catch (error) {
      logger.error('Failed to enqueue webhook:', error);
      throw error;
    }
  }

  /**
   * Inicia o processamento da fila
   */
  private startProcessing(): void {
    if (this.isProcessing) return;

    this.isProcessing = true;
    this.processingInterval = setInterval(() => {
      this.processQueue().catch(error => {
        logger.error('Error processing webhook queue:', error);
      });
    }, this.PROCESSING_INTERVAL);

    logger.info('Webhook queue processing started');
  }

  /**
   * Para o processamento da fila
   */
  stopProcessing(): void {
    if (this.processingInterval) {
      clearInterval(this.processingInterval);
      this.processingInterval = null;
    }
    this.isProcessing = false;
    logger.info('Webhook queue processing stopped');
  }

  /**
   * Processa jobs da fila
   */
  private async processQueue(): Promise<void> {
    try {
      // Verificar quantos jobs estão sendo processados
      const processingCount = await this.redis.llen(this.PROCESSING_KEY);
      if (processingCount >= this.MAX_CONCURRENT_JOBS) {
        return; // Aguardar jobs em processamento terminarem
      }

      // Mover job da fila principal para processamento
      const jobData = await this.redis.brpoplpush(
        this.QUEUE_KEY,
        this.PROCESSING_KEY,
        1 // timeout de 1 segundo
      );

      if (!jobData) return;

      const job: WebhookJob = JSON.parse(jobData);
      await this.processJob(job);
    } catch (error) {
      logger.error('Error in processQueue:', error);
    }
  }

  /**
   * Processa um job individual
   */
  private async processJob(job: WebhookJob): Promise<void> {
    try {
      logger.debug(`Processing webhook job: ${job.id}`, {
        instanceId: job.instanceId,
        event: job.event,
        retries: job.retries
      });

      // Processar o webhook
      await this.sendWebhookRequest(job.url, job.data, job.event);

      // Remover job da lista de processamento
      await this.removeFromProcessing(job);

      logger.debug(`Webhook job completed: ${job.id}`);
    } catch (error) {
      logger.error(`Webhook job failed: ${job.id}`, error);
      await this.handleJobFailure(job, error);
    }
  }

  /**
   * Trata falhas no processamento de jobs
   */
  private async handleJobFailure(job: WebhookJob, error: any): Promise<void> {
    try {
      // Remover da lista de processamento
      await this.removeFromProcessing(job);

      // Verificar se deve tentar novamente
      if (job.retries < job.maxRetries) {
        job.retries++;
        
        // Aguardar antes de tentar novamente
        setTimeout(async () => {
          try {
            await this.redis.lpush(this.QUEUE_KEY, JSON.stringify(job));
            logger.debug(`Webhook job requeued: ${job.id}, retry ${job.retries}`);
          } catch (requeueError) {
            logger.error(`Failed to requeue job: ${job.id}`, requeueError);
          }
        }, this.RETRY_DELAY * job.retries); // Backoff exponencial
      } else {
        logger.error(`Webhook job failed permanently: ${job.id}`, {
          instanceId: job.instanceId,
          event: job.event,
          error: error.message
        });
      }
    } catch (handleError) {
      logger.error(`Error handling job failure: ${job.id}`, handleError);
    }
  }

  /**
   * Remove job da lista de processamento
   */
  private async removeFromProcessing(job: WebhookJob): Promise<void> {
    try {
      await this.redis.lrem(this.PROCESSING_KEY, 1, JSON.stringify(job));
    } catch (error) {
      logger.error(`Failed to remove job from processing: ${job.id}`, error);
    }
  }

  /**
   * Obtém estatísticas da fila
   */
  async getQueueStats(): Promise<{
    pending: number;
    processing: number;
    total: number;
  }> {
    try {
      const [pending, processing] = await Promise.all([
        this.redis.llen(this.QUEUE_KEY),
        this.redis.llen(this.PROCESSING_KEY)
      ]);

      return {
        pending,
        processing,
        total: pending + processing
      };
    } catch (error) {
      logger.error('Failed to get queue stats:', error);
      return { pending: 0, processing: 0, total: 0 };
    }
  }

  /**
   * Limpa a fila (usar com cuidado)
   */
  async clearQueue(): Promise<void> {
    try {
      await Promise.all([
        this.redis.del(this.QUEUE_KEY),
        this.redis.del(this.PROCESSING_KEY)
      ]);
      logger.info('Webhook queue cleared');
    } catch (error) {
      logger.error('Failed to clear queue:', error);
      throw error;
    }
  }

  /**
   * Envia requisição de webhook
   */
  private async sendWebhookRequest(url: string, payload: any, eventType: string): Promise<void> {
    try {
      const response = await axios.post(url, payload, {
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "BaileysAPI/1.0",
          "X-Webhook-Event": eventType
        },
        timeout: 30000 // 30 segundos - timeout aumentado
      });

      if (response.status >= 200 && response.status < 300) {
        logger.info(`✅ Webhook entregue: ${eventType} para ${url}, status: ${response.status}`);
      } else {
        throw new Error(`Status HTTP inesperado: ${response.status}`);
      }
    } catch (error) {
      logger.error(`❌ Erro ao enviar webhook ${eventType}: ${error.message}`);
      throw error;
    }
  }

  /**
   * Fecha a conexão Redis
   */
  async close(): Promise<void> {
    this.stopProcessing();
    await this.redis.quit();
  }
}

// Instância singleton
export const webhookQueueService = new WebhookQueueService();
export { WebhookQueueService };