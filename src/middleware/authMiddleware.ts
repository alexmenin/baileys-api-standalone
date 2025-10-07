import { Request, Response, NextFunction } from 'express';
import AppError from '../errors/AppError';

// Token fixo para autenticação global
// Em ambiente de produção, este token deveria ser armazenado em variáveis de ambiente
const GLOBAL_AUTH_TOKEN = '2t0ZpZlKZCDHuwEc32UrUGgL97bj16S98J4B9O5UMaycTBTF2FauoHmJG26z9tcZQeSwOaOHcdr6wAReKXC3yQVAFYptsojfTVZJujbVzJpiS8OAGs9SRIw9BD4v72ekt5zbECgWF4KHfYQ2OySG1YYMk9xlRDQRfFPjRyXzZbjCE28kgD8EjTF53OQd45d74tHuQgtBphOmOswbs6kzokq6ySOXP8lWGDtWj5CLO2t0YOMzd3LJy19qojdMdAVlouM3DTJRLojGbmMzxEw6rhtT0khBRPptYKXYpjZIdWHjbFbsPmdcb7hw5FFHLawteUTdfWYsbgCZUfAqzJeh6JqkeGx7QAGvyQae4sedV2aqI0TLZuoxtVVgsb9h3bVaPHkpkWwS0KDwyRdbSdt1VhDSo1mJfa4ZrZTsr9HX0KR0woCzWsgKfRC6S2qHaXOtFzZvJJGlRc6HioEqz1CWF6c2HkuAYgPE1QcvZGRUkXaxZkT4pPoGquxhuMwZY0Du';

export const authMiddleware = (req: Request, res: Response, next: NextFunction) => {
  const token = req.headers.authorization?.split(' ')[1];

  if (!token) {
    throw new AppError('Token de autorização não fornecido', 401);
  }

  if (token !== GLOBAL_AUTH_TOKEN) {
    throw new AppError('Token de autorização inválido', 401);
  }

  next();
}; 