'use strict';

/*
 * OpenAPI 3.0 description of the TravelHorizon API.
 * Served as JSON at /api/openapi.json and shown with Swagger UI at /api/docs.
 */

const DATA = require('../public/data.js');

const TOURS = Object.keys(DATA.tours);

function errorExample(code, extra) {
  return { 'application/json': { schema: { $ref: '#/components/schemas/Error' }, example: { error: code, ...extra } } };
}

function err(description, code, extra) {
  return { description, content: errorExample(code, extra) };
}

const R = {
  forbiddenOrigin: err('Запрос пришёл не с этого сайта (проверка заголовков Origin / Sec-Fetch-Site / Referer).', 'forbidden_origin'),
  unsupported: err('Тело запроса должно быть в формате `application/json`.', 'unsupported_media_type'),
  invalidJson: err('Тело запроса — не корректный JSON.', 'invalid_json'),
  tooLarge: err('Тело запроса слишком большое.', 'payload_too_large'),
  rateLimited: {
    description: 'Слишком много запросов. Заголовок `Retry-After` и поле `retryAfter` — через сколько секунд можно повторить.',
    headers: { 'Retry-After': { schema: { type: 'integer' }, description: 'Секунд до следующей попытки' } },
    content: errorExample('rate_limited', { retryAfter: 540 })
  },
  unauthorized: err('Нет активной сессии (cookie не передана или истекла).', 'unauthorized'),
  invalidCsrf: err('Заголовок `X-CSRF-Token` отсутствует или не совпадает с токеном сессии.', 'invalid_csrf')
};

const spec = {
  openapi: '3.0.3',
  info: {
    title: 'TravelHorizon API',
    version: '1.2.0',
    description: [
      'API сайта TravelHorizon — путешествия по Кыргызстану в небольших группах.',
      '',
      '**Как пользоваться «Try it out»:** документация открыта на том же домене, что и API, поэтому браузер сам',
      'отправляет cookie сессии. Порядок для защищённых запросов:',
      '',
      '1. Пользователь: `POST /api/auth/register` или `POST /api/auth/login` → cookie `th_user` ставится автоматически → `GET /api/auth/me`.',
      '2. Редактор: `POST /api/admin/login` → скопируйте `csrfToken` из ответа → кнопка **Authorize** → поле `csrfToken` → вставьте значение.',
      '',
      'Все ошибки возвращаются в одном формате: `{ "error": "код_ошибки", ...детали }`.',
      '',
      'POST/PUT/DELETE принимают только `Content-Type: application/json` и только запросы с этого же сайта (проверка Origin).'
    ].join('\n')
  },
  servers: [{ url: '/', description: 'Этот сервер' }],
  tags: [
    { name: 'Сайт', description: 'Публичные запросы, без входа' },
    { name: 'Пользователи', description: 'Регистрация и вход посетителей сайта' },
    { name: 'Редактор', description: 'Вход администратора и редактирование текстов сайта' },
    { name: 'Служебное', description: 'Проверка состояния сервера' }
  ],
  paths: {
    '/api/content': {
      get: {
        tags: ['Сайт'],
        summary: 'Получить отредактированные тексты сайта',
        description: 'Возвращает тексты, изменённые в редакторе, для трёх языков. Ключи, которых нет в ответе, берутся из встроенных переводов (`public/i18n.js`).',
        operationId: 'getContent',
        responses: {
          200: {
            description: 'Текущие правки текстов',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ContentState' }, example: { overrides: { en: {}, ru: { 'home.hero.title': 'Высокогорье без спешки.' }, ky: {} }, updatedAt: '2026-12-10T09:30:00.000Z' } } }
          }
        }
      }
    },
    '/api/contact': {
      post: {
        tags: ['Сайт'],
        summary: 'Отправить заявку на тур',
        description: 'Проверяет форму, считает ориентировочную стоимость (`цена тура × путешественники`) и пересылает заявку в Telegram-чат компании. ' +
          '**Внимание:** успешный запрос отправляет настоящее сообщение в Telegram.\n\nЛимит: 5 заявок за 10 минут с одного IP.',
        operationId: 'sendEnquiry',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Enquiry' } } }
        },
        responses: {
          200: {
            description: 'Заявка доставлена',
            content: { 'application/json': { schema: { type: 'object', properties: { sent: { type: 'boolean', example: true }, estimatedTotal: { type: 'integer', nullable: true, example: 2220, description: 'Ориентировочная сумма в USD; `null`, если тур не выбран' } } } } }
          },
          400: {
            description: 'Ошибка в полях формы. В `fields` перечислены неверные поля.',
            content: errorExample('validation', { fields: { email: 'invalid', travelers: 'invalid' } })
          },
          403: R.forbiddenOrigin,
          413: R.tooLarge,
          415: R.unsupported,
          429: R.rateLimited,
          502: err('Telegram не принял сообщение (неверный токен, чат не найден, нет сети).', 'delivery_failed'),
          503: err('На сервере не заданы TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID.', 'delivery_unavailable')
        }
      }
    },
    '/api/auth/register': {
      post: {
        tags: ['Пользователи'],
        summary: 'Регистрация нового пользователя',
        description: 'Создаёт аккаунт и сразу выполняет вход: в ответе ставится HttpOnly-cookie `th_user` (на продакшене `__Host-th_user`) на 30 дней.\n\n' +
          'Требования: имя 2–100 символов; корректный e-mail (регистр не важен); пароль 8–128 символов, минимум одна буква и одна цифра.\n\nЛимит: 10 регистраций за 15 минут с одного IP.',
        operationId: 'register',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/RegisterRequest' } } }
        },
        responses: {
          201: {
            description: 'Пользователь создан и вошёл',
            headers: { 'Set-Cookie': { schema: { type: 'string' }, description: 'Cookie сессии пользователя' } },
            content: { 'application/json': { schema: { $ref: '#/components/schemas/AuthResponse' } } }
          },
          400: {
            description: 'Ошибка в полях. `password`: `too_short` (меньше 8 символов) или `weak` (нет буквы или цифры).',
            content: errorExample('validation', { fields: { password: 'weak' } })
          },
          403: R.forbiddenOrigin,
          409: err('Этот e-mail уже зарегистрирован.', 'email_taken'),
          415: R.unsupported,
          429: R.rateLimited
        }
      }
    },
    '/api/auth/login': {
      post: {
        tags: ['Пользователи'],
        summary: 'Вход пользователя',
        description: 'Проверяет e-mail и пароль и ставит cookie сессии `th_user`. После 10 неверных попыток с одного IP вход блокируется на 15 минут.',
        operationId: 'login',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/LoginRequest' } } }
        },
        responses: {
          200: {
            description: 'Вход выполнен',
            headers: { 'Set-Cookie': { schema: { type: 'string' }, description: 'Cookie сессии пользователя' } },
            content: { 'application/json': { schema: { $ref: '#/components/schemas/AuthResponse' } } }
          },
          401: err('Неверный e-mail или пароль.', 'invalid_credentials'),
          403: R.forbiddenOrigin,
          415: R.unsupported,
          429: R.rateLimited
        }
      }
    },
    '/api/auth/me': {
      get: {
        tags: ['Пользователи'],
        summary: 'Текущий пользователь',
        description: 'Возвращает данные пользователя по cookie сессии. Сначала выполните `register` или `login`.',
        operationId: 'me',
        security: [{ userCookie: [] }],
        responses: {
          200: { description: 'Пользователь вошёл', content: { 'application/json': { schema: { $ref: '#/components/schemas/AuthResponse' } } } },
          401: { description: 'Пользователь не вошёл', content: { 'application/json': { schema: { type: 'object', properties: { authenticated: { type: 'boolean', example: false } } } } } }
        }
      }
    },
    '/api/auth/logout': {
      post: {
        tags: ['Пользователи'],
        summary: 'Выход пользователя',
        description: 'Удаляет cookie сессии. Запрос без тела.',
        operationId: 'logout',
        responses: {
          200: { description: 'Пользователь вышел', content: { 'application/json': { schema: { type: 'object', properties: { signedOut: { type: 'boolean', example: true } } } } } },
          403: R.forbiddenOrigin
        }
      }
    },
    '/api/auth/providers': {
      get: {
        tags: ['Пользователи'],
        summary: 'Доступные способы входа',
        description: 'Показывает, включён ли вход через Google (заданы ли GOOGLE_CLIENT_ID и GOOGLE_CLIENT_SECRET). Фронтенд показывает кнопку Google только при `google: true`.',
        operationId: 'authProviders',
        responses: {
          200: { description: 'Способы входа', content: { 'application/json': { schema: { type: 'object', properties: { password: { type: 'boolean', example: true }, google: { type: 'boolean', example: true } } } } } }
        }
      }
    },
    '/api/auth/google': {
      get: {
        tags: ['Пользователи'],
        summary: 'Вход / регистрация через Google — шаг 1',
        description: 'Перенаправляет браузер на страницу выбора аккаунта Google (OAuth 2.0, scope `openid email profile`). ' +
          'Ставит cookie `th_gstate` с одноразовым `state` (10 минут) для защиты от CSRF.\n\n' +
          '**Открывайте этот адрес в браузере, а не через «Try it out»:** Swagger не может пройти редирект на Google.',
        operationId: 'googleStart',
        parameters: [{ name: 'lang', in: 'query', required: false, schema: { type: 'string', enum: DATA.languages }, description: 'Язык страницы Google' }],
        responses: {
          302: {
            description: 'Редирект на `accounts.google.com`. Если Google не настроен — на `/login.html?error=google_unavailable`.',
            headers: { Location: { schema: { type: 'string' } }, 'Set-Cookie': { schema: { type: 'string' }, description: 'Cookie `th_gstate`' } }
          }
        }
      }
    },
    '/api/auth/google/callback': {
      get: {
        tags: ['Пользователи'],
        summary: 'Вход / регистрация через Google — шаг 2 (возврат от Google)',
        description: 'Сюда Google возвращает пользователя. Сервер сверяет `state` с cookie, обменивает `code` на токен, получает профиль ' +
          '(id, email, имя) и:\n- находит аккаунт по Google id, или\n- привязывает Google к аккаунту с тем же email, или\n- создаёт новый аккаунт без пароля.\n\n' +
          'Затем ставит cookie сессии `th_user` и перенаправляет в `/account.html`. Этот адрес нужно указать в Google Cloud Console как *Authorized redirect URI*.',
        operationId: 'googleCallback',
        parameters: [
          { name: 'code', in: 'query', schema: { type: 'string' }, description: 'Одноразовый код от Google' },
          { name: 'state', in: 'query', schema: { type: 'string' }, description: 'Должен совпадать с cookie `th_gstate`' },
          { name: 'error', in: 'query', schema: { type: 'string' }, description: 'Например `access_denied`, если пользователь отменил вход' }
        ],
        responses: {
          302: {
            description: 'Успех — `/account.html`. Ошибка — `/login.html?error=КОД`, где КОД: `google_failed` (неверный state/code, Google недоступен), ' +
              '`google_cancelled` (пользователь отменил), `google_unverified` (email не подтверждён), `google_unavailable` (не настроено).',
            headers: { Location: { schema: { type: 'string' } } }
          }
        }
      }
    },
    '/api/admin/login': {
      post: {
        tags: ['Редактор'],
        summary: 'Вход в редактор сайта',
        description: 'Логин и пароль задаются переменными окружения ADMIN_USERNAME / ADMIN_PASSWORD. Ставит cookie `th_admin` (12 часов) и возвращает `csrfToken` — его нужно передавать в заголовке `X-CSRF-Token` во всех изменяющих запросах редактора.\n\nПосле 5 неверных паролей вход блокируется на 15 минут.',
        operationId: 'adminLogin',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/AdminLoginRequest' } } }
        },
        responses: {
          200: { description: 'Вход выполнен', content: { 'application/json': { schema: { $ref: '#/components/schemas/AdminSession' } } } },
          401: err('Неверный логин или пароль.', 'invalid_credentials'),
          403: R.forbiddenOrigin,
          415: R.unsupported,
          429: R.rateLimited,
          503: err('Вход в редактор не настроен на сервере.', 'admin_not_configured')
        }
      }
    },
    '/api/admin/session': {
      get: {
        tags: ['Редактор'],
        summary: 'Проверить сессию редактора',
        description: 'Возвращает данные сессии и действующий `csrfToken`.',
        operationId: 'adminSession',
        security: [{ adminCookie: [] }],
        responses: {
          200: { description: 'Сессия активна', content: { 'application/json': { schema: { $ref: '#/components/schemas/AdminSession' } } } },
          401: { description: 'Нет сессии', content: { 'application/json': { schema: { type: 'object', properties: { authenticated: { type: 'boolean', example: false } } } } } }
        }
      }
    },
    '/api/admin/content': {
      put: {
        tags: ['Редактор'],
        summary: 'Сохранить тексты сайта',
        description: 'Полностью заменяет сохранённые правки. Ключи должны существовать в `public/i18n.js` (кроме `admin.*`), значения — строки до 5000 символов. Посетители видят изменения сразу.',
        operationId: 'saveContent',
        security: [{ adminCookie: [], csrfToken: [] }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', properties: { overrides: { $ref: '#/components/schemas/Overrides' } }, required: ['overrides'] }, example: { overrides: { en: { 'home.hero.title': 'The highlands, slowly.' }, ru: {}, ky: {} } } } }
        },
        responses: {
          200: {
            description: 'Сохранено',
            content: { 'application/json': { schema: { type: 'object', properties: { saved: { type: 'boolean', example: true }, updatedAt: { type: 'string', format: 'date-time' }, overrides: { $ref: '#/components/schemas/Overrides' } } } } }
          },
          400: { description: 'Неизвестный язык или ключ, значение не строка или слишком длинное', content: errorExample('validation', { details: ['Unknown text key "foo".'] }) },
          401: R.unauthorized,
          403: R.invalidCsrf,
          413: R.tooLarge,
          415: R.unsupported
        }
      },
      delete: {
        tags: ['Редактор'],
        summary: 'Вернуть исходные тексты',
        description: 'Удаляет все сохранённые правки.',
        operationId: 'restoreContent',
        security: [{ adminCookie: [], csrfToken: [] }],
        responses: {
          200: { description: 'Правки удалены', content: { 'application/json': { schema: { type: 'object', properties: { restored: { type: 'boolean', example: true }, overrides: { $ref: '#/components/schemas/Overrides' } } } } } },
          401: R.unauthorized,
          403: R.invalidCsrf
        }
      }
    },
    '/api/admin/logout': {
      post: {
        tags: ['Редактор'],
        summary: 'Выйти из редактора',
        operationId: 'adminLogout',
        security: [{ adminCookie: [], csrfToken: [] }],
        responses: {
          200: { description: 'Сессия закрыта', content: { 'application/json': { schema: { type: 'object', properties: { signedOut: { type: 'boolean', example: true } } } } } },
          401: R.unauthorized,
          403: R.invalidCsrf
        }
      }
    },
    '/healthz': {
      get: {
        tags: ['Служебное'],
        summary: 'Проверка состояния',
        description: 'Используется Render для health check. Показывает, настроены ли Telegram и вход в редактор.',
        operationId: 'health',
        responses: {
          200: { description: 'Сервер работает', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' }, telegram: { type: 'boolean' }, admin: { type: 'boolean' }, google: { type: 'boolean' } } }, example: { ok: true, telegram: true, admin: true, google: true } } } }
        }
      }
    }
  },
  components: {
    securitySchemes: {
      userCookie: { type: 'apiKey', in: 'cookie', name: 'th_user', description: 'Cookie сессии пользователя. На продакшене называется `__Host-th_user`. Браузер отправляет её сам.' },
      adminCookie: { type: 'apiKey', in: 'cookie', name: 'th_admin', description: 'Cookie сессии редактора. На продакшене называется `__Host-th_admin`. Браузер отправляет её сам.' },
      csrfToken: { type: 'apiKey', in: 'header', name: 'X-CSRF-Token', description: 'Значение `csrfToken` из ответа `POST /api/admin/login` или `GET /api/admin/session`.' }
    },
    schemas: {
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: { type: 'string', description: 'Код ошибки', example: 'validation' },
          fields: { type: 'object', additionalProperties: { type: 'string' }, description: 'Неверные поля формы (только для `validation`)' },
          details: { type: 'array', items: { type: 'string' }, description: 'Описание ошибок (редактор)' },
          retryAfter: { type: 'integer', description: 'Секунд до повторной попытки (для `rate_limited`)' }
        }
      },
      Enquiry: {
        type: 'object',
        required: ['name', 'email', 'travelers', 'interest'],
        properties: {
          name: { type: 'string', maxLength: 100, example: 'Айгерим' },
          email: { type: 'string', format: 'email', maxLength: 254, example: 'aigerim@example.com' },
          tour: { type: 'string', enum: ['', ...TOURS], description: 'Код тура; пустая строка — тур не выбран', example: 'song' },
          travelers: { type: 'integer', minimum: DATA.travelers.min, maximum: DATA.travelers.max, example: 3 },
          interest: { type: 'string', enum: DATA.interests, example: 'general' },
          message: { type: 'string', maxLength: 2000, example: 'Конец июня, вегетарианское питание.' },
          language: { type: 'string', enum: DATA.languages, default: 'en', example: 'ru' },
          website: { type: 'string', description: 'Скрытое поле-ловушка для ботов. Люди оставляют его пустым.', example: '' }
        }
      },
      RegisterRequest: {
        type: 'object',
        required: ['name', 'email', 'password'],
        properties: {
          name: { type: 'string', minLength: 2, maxLength: 100, example: 'Актан' },
          email: { type: 'string', format: 'email', maxLength: 254, example: 'aktan@example.com' },
          password: { type: 'string', format: 'password', minLength: 8, maxLength: 128, description: 'Минимум одна буква и одна цифра', example: 'travel2026' }
        }
      },
      LoginRequest: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', format: 'email', example: 'aktan@example.com' },
          password: { type: 'string', format: 'password', example: 'travel2026' }
        }
      },
      User: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid', example: '3f0c1a52-8f5e-4b8a-9b62-1d2f6a0e7c11' },
          name: { type: 'string', example: 'Актан' },
          email: { type: 'string', format: 'email', example: 'aktan@example.com' },
          picture: { type: 'string', nullable: true, description: 'Фото из Google, если вход через Google' },
          providers: { type: 'array', items: { type: 'string', enum: ['password', 'google'] }, description: 'Способы входа этого пользователя', example: ['password'] },
          createdAt: { type: 'string', format: 'date-time', example: '2026-12-15T08:00:00.000Z' }
        }
      },
      AuthResponse: {
        type: 'object',
        properties: {
          authenticated: { type: 'boolean', example: true },
          user: { $ref: '#/components/schemas/User' },
          expiresAt: { type: 'string', format: 'date-time', description: 'Когда истечёт сессия' }
        }
      },
      AdminLoginRequest: {
        type: 'object',
        required: ['username', 'password'],
        properties: {
          username: { type: 'string', example: 'editor' },
          password: { type: 'string', format: 'password', minLength: 12 }
        }
      },
      AdminSession: {
        type: 'object',
        properties: {
          authenticated: { type: 'boolean', example: true },
          username: { type: 'string', example: 'editor' },
          csrfToken: { type: 'string', example: 'kJ3n...Q8' },
          expiresAt: { type: 'string', format: 'date-time' }
        }
      },
      Overrides: {
        type: 'object',
        description: 'Правки текстов по языкам: `{ "en": { "ключ": "текст" }, "ru": {...}, "ky": {...} }`',
        properties: Object.fromEntries(DATA.languages.map((lang) => [lang, { type: 'object', additionalProperties: { type: 'string', maxLength: 5000 } }]))
      },
      ContentState: {
        type: 'object',
        properties: {
          overrides: { $ref: '#/components/schemas/Overrides' },
          updatedAt: { type: 'string', format: 'date-time', nullable: true }
        }
      }
    }
  }
};

module.exports = spec;
