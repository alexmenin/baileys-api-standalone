import { Sequelize } from "sequelize";
import { Umzug, SequelizeStorage } from "umzug";
import { logger } from "../../utils/logger";
import path from "path";
import setupDatabase from "./setupDatabase";

const runMigrations = async (): Promise<void> => {
  try {
    // Primeiro, configura o banco de dados
    await setupDatabase();
    
    // Agora, conecta ao banco de dados
    const sequelize = new Sequelize({
      dialect: "postgres",
      host: process.env.DB_HOST || "localhost",
      port: parseInt(process.env.DB_PORT || "5432", 10),
      username: process.env.DB_USER || "codechat",
      password: process.env.DB_PASS || "BlN1qUp7mUSU002wja4L",
      database: process.env.DB_NAME || "codechat",
      logging: false
    });

    // Configurar o Umzug para gerenciar migrações
    const umzug = new Umzug({
      migrations: {
        glob: path.join(__dirname, "../migrations/*.js"),
      },
      context: sequelize.getQueryInterface(),
      storage: new SequelizeStorage({ sequelize }),
      logger: console,
    });

    // Executar migrações pendentes
    await umzug.up();
    logger.info("Migrações executadas com sucesso!");

    // Fechar a conexão
    await sequelize.close();
  } catch (error) {
    logger.error("Erro ao executar migrações:", error);
    throw error;
  }
};

// Se executado diretamente (não importado como módulo)
if (require.main === module) {
  runMigrations()
    .then(() => {
      logger.info("Script de migrações concluído com sucesso!");
      process.exit(0);
    })
    .catch((error) => {
      logger.error("Erro durante a execução do script de migrações:", error);
      process.exit(1);
    });
}

export default runMigrations; 