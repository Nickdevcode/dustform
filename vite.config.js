import { defineConfig, loadEnv } from 'vite';

/**
 * Roda as funções de `api/` durante o desenvolvimento.
 *
 * Em produção a Vercel expõe `api/shape.js` como função serverless
 * automaticamente. Localmente ninguém faz isso, então montamos o MESMO
 * módulo como middleware — o que garante que o código testado aqui é
 * literalmente o código que vai pro ar, em vez de um mock que diverge.
 */
function apiRoutes(env) {
  return {
    name: 'dustform-api-dev',
    configureServer(server) {
      // O handler lê a chave de process.env; em dev ela vem do .env via loadEnv.
      const chaves = [
        'POLY_PIZZA_KEY',
        'SKETCHFAB_TOKEN',
        'SMITHSONIAN_KEY',
        'THINGIVERSE_TOKEN',
        'ANTHROPIC_API_KEY',
      ];
      for (const chave of chaves) {
        if (env[chave]) process.env[chave] = env[chave];
      }

      const rotas = [
        'shape',
        'objaverse',
        'polyhaven',
        'sketchfab',
        'smithsonian',
        'thingiverse',
        'route',
        'select',
      ];
      for (const route of rotas) {
        server.middlewares.use(`/api/${route}`, async (req, res, next) => {
          try {
            // Import dinâmico a cada chamada: assim editar o handler não
            // exige reiniciar o servidor.
            const module = await server.ssrLoadModule(`/api/${route}.js`);
            await module.default(req, res);
          } catch (error) {
            server.config.logger.error(`[dustform] /api/${route} falhou: ${error}`);
            next(error);
          }
        });
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  // '' como prefixo carrega TODAS as variáveis, não só as VITE_*. A chave
  // não pode ter prefixo VITE_ justamente para não vazar no bundle.
  const env = loadEnv(mode, process.cwd(), '');

  return {
    plugins: [apiRoutes(env)],
    server: {
      port: 5173,
      open: false,
    },
    build: {
      target: 'es2022',
      rollupOptions: {
        output: {
          // Three é grande e muda pouco: em chunk próprio ele fica em cache do
          // navegador entre deploys. O Rolldown (Vite 8) exige função aqui.
          manualChunks(id) {
            if (id.includes('node_modules/three')) return 'three';
            return null;
          },
        },
      },
    },
  };
});
