import { Sequelize } from "sequelize";
import { logger } from "../../utils/logger";

const setupDatabase = async (): Promise<void> => {
  try {
    const sequelize = new Sequelize({
      dialect: "postgres",
      host: process.env.DB_HOST || "localhost",
      port: parseInt(process.env.DB_PORT || "5432", 10),
      username: process.env.DB_USER || "codechat",
      password: process.env.DB_PASS || "BlN1qUp7mUSU002wja4L",
      database: process.env.DB_NAME || "codechat",
      logging: false
    });

    // Testar a conexão
    await sequelize.authenticate();
    logger.info("Conexão com o banco de dados estabelecida com sucesso.");

    // Verificar se o banco de dados existe, caso contrário cria
    try {
      await sequelize.query(`CREATE DATABASE ${process.env.DB_NAME || "codechat"}`);
      logger.info(`Banco de dados ${process.env.DB_NAME || "codechat"} criado.`);
    } catch (error) {
      logger.info(`Banco de dados ${process.env.DB_NAME || "codechat"} já existe.`);
    }

    // Fechar a conexão
    await sequelize.close();
  } catch (error) {
    logger.error("Erro ao configurar o banco de dados:", error);
    throw error;
  }
};

export default setupDatabase; 