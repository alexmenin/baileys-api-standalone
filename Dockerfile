# Use a imagem oficial do Node.js como base
FROM node:20-alpine

# Instale o ffmpeg para conversão de áudio
RUN apk add --no-cache ffmpeg

# Defina o diretório de trabalho dentro do contêiner
WORKDIR /app

# Copie os arquivos package.json e package-lock.json para o diretório de trabalho
COPY package*.json ./

# Instale as dependências do projeto
RUN npm install --production

# Copie o restante do código da aplicação para o diretório de trabalho
COPY . .

# Compile o TypeScript para JavaScript
RUN npm run build

# Exponha a porta em que a aplicação será executada
EXPOSE 8084

# Comando para iniciar a aplicação
CMD ["npm", "start"]