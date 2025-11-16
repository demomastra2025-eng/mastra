
import { Mastra } from '@mastra/core/mastra';
import { registerApiRoute } from '@mastra/core/server';
import { PinoLogger } from '@mastra/loggers';
import { baqytAgent } from './agents/baqyt-agent';
import { postgresStore } from './storage/postgres';


export const mastra = new Mastra({
  agents: { baqytAgent },
  storage: postgresStore,
  logger: new PinoLogger({
    name: 'Mastra',
    level: 'info',
  }),
  server: {
    apiRoutes: [
      registerApiRoute('/webhookevolution', {
        method: 'POST',
        middleware: [
          async (c, next) => {
            // Проверка API key если указан в headers
            const authHeader = c.req.header('Authorization');
            if (authHeader && authHeader.startsWith('Bearer ')) {
              const apiKey = authHeader.slice(7);
              // Здесь можно добавить проверку apiKey, например, сравнить с env переменной
              // Пока просто логируем
              console.log('API Key received:', apiKey);
            }
            await next();
          },
        ],
        handler: async (c) => {
          try {
            const body = await c.req.json();
            console.log('📨 Raw webhook body:', JSON.stringify(body, null, 2));

            // Поддержка разных форматов Evolution API
            let content, sessionId, remoteJid, pushName, files;

            if (body.query && body.inputs) {
              // Dify-стиль
              content = body.query;
              sessionId = body.inputs.sessionId;
              remoteJid = body.inputs.remoteJid || body.user;
              pushName = body.inputs.pushName;
              files = body.files;
            } else {
              // Прямой стиль
              ({ content, sessionId, remoteJid, pushName, files } = body);
            }

            console.log('🔗 Webhook received:', {
              remoteJid,
              pushName,
              sessionId,
              content: content?.substring(0, 100) + (content?.length > 100 ? '...' : ''),
              hasFiles: !!files?.length,
            });

            if (!content) {
              console.log('❌ Missing content in webhook request');
              return c.json({ error: 'Missing content' }, 400);
            }

            // Получить агента
            const agent = c.get('mastra').getAgent('baqytAgent');

            let messages: any = content;

            // Обработка изображений - Evolution API отправляет query + files
            if (files && files.some((f: any) => f.type === 'image')) {
              const imageFile = files.find((f: any) => f.type === 'image');
              const description = content || 'Посмотри на это изображение';

              if (imageFile) {
                console.log('🖼️ Processing image message:', { description, imageUrl: imageFile.url?.substring(0, 50) + '...' });
                messages = [
                  {
                    role: 'user',
                    content: [
                      { type: 'text', text: description },
                      {
                        type: 'image',
                        image: imageFile.url, // base64 или URL
                      },
                    ],
                  },
                ];
              }
            }

            // Обработка аудио - Evolution API отправляет "audioMessage|ID"
            if (content.startsWith('audioMessage|')) {
              console.log('🎵 Processing audio message - waiting for transcription');
              // Evolution API должен отправить отдельный запрос с транскрибацией
              // Пока возвращаем сообщение ожидания
              messages = `Вы отправили голосовое сообщение. Жду транскрибации...`;
            }

            // Обработка аудио после транскрибации
            if (content.startsWith('[audio]')) {
              const transcription = content.replace('[audio]', '').trim();
              console.log('🎵 Processing transcribed audio:', { transcription: transcription.substring(0, 100) + '...' });
              messages = `Пользователь отправил голосовое сообщение. Транскрибация: "${transcription}"`;
            }

            let messageType = 'text';
            if (Array.isArray(messages)) {
              messageType = 'multimodal';
            } else if (content.startsWith('[audio]')) {
              messageType = 'audio_transcription';
            } else if (content.startsWith('audioMessage|')) {
              messageType = 'audio_pending';
            } else if (files && files.some((f: any) => f.type === 'image')) {
              messageType = 'image';
            }

            console.log('🤖 Calling agent with:', {
              thread: sessionId || remoteJid,
              resource: remoteJid,
              messageType,
            });

            // Вызвать агента
            const response = await agent.generate(messages, {
              memory: {
                thread: sessionId || remoteJid,
                resource: remoteJid,
              },
            });

            const responseData = {
              answer: response.text,
              output: response.text,
              conversation_id: sessionId || remoteJid,
              reply: response.text,
              status: "success",
            };

            console.log('✅ Agent response:', {
              responseLength: response.text?.length || 0,
              responsePreview: response.text?.substring(0, 100) + (response.text?.length > 100 ? '...' : ''),
            });

            // Для Evolution Bot нужен формат { message: "..." }
            const evolutionBotResponse = {
              message: response.text,
              linkPreview: true,
            };

            console.log('📤 Returning to Evolution API (Evolution Bot format):', JSON.stringify(evolutionBotResponse, null, 2));

            // Возвращаем в формате Evolution Bot
            return c.json(evolutionBotResponse);
          } catch (error) {
            console.error('❌ Webhook error:', error);
            return c.json({ error: 'Internal server error' }, 500);
          }
        },
      }),
    ],
  },
});
