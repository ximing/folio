export const ERROR_MESSAGES = {
  VALIDATION_ERROR: '请求参数不合法',
  NOT_FOUND: '资源不存在',
  INTERNAL_ERROR: '服务器内部错误',
  RATE_LIMITED: '请求过于频繁，请稍后再试',

  REGISTRATION_DISABLED: '无权限，当前书库暂不开放注册。',
  ACCESS_DENIED: '无权限，仅限已有账号登录。',
  INVALID_CREDENTIALS: '邮箱或密码错误',
  WRONG_PASSWORD: '当前密码不正确',
  PASSWORD_NOT_SET: '此账号没有本地密码',
  INVALID_TOKEN: '登录已过期',
  EMAIL_ALREADY_REGISTERED: '邮箱已注册',
  EMAIL_TAKEN: '该邮箱已被使用',
  OIDC_EMAIL_EXISTS: '该邮箱已存在，请使用统一账号登录',
  OIDC_PROVISION_FAILED: '暂时无法开通统一账号，请稍后再试',

  ACCESS_TOKEN_NOT_FOUND: '接口令牌不存在',
  ACCESS_TOKEN_LIMIT: '最多 20 个接口令牌',

  STORAGE_NOT_CONFIGURED: '对象存储未配置',
  INVALID_COVER: '封面文件不合法（仅支持 jpg/png/webp 且不超过 10MB）',

  BOOK_NOT_FOUND: '书籍不存在',
  BOOK_FILE_NOT_FOUND: '书籍文件不存在',
  BOOK_FILE_INVALID: '请上传有效的 TXT 书籍文件',
  BOOK_EMPTY: '书籍正文为空',
  BOOK_TOO_LARGE: '书籍文件超出大小限制',
  DUPLICATE_BOOK: '书架中已存在相同内容的书籍',
  CHAPTER_NOT_FOUND: '章节不存在',
  CHARACTER_NOTHING_READ: '请先读到这一段。人物卡片只记你已经读过的原文。',
  CHARACTER_NOT_READ: '这句话还在当前阅读位置之后。先读到这里，再记成人物。',
  CHARACTER_EXCERPT_INVALID: '划线必须是这一段原文里的连续文字，最多 200 字。',
  CHARACTER_NAME_INVALID: '请写一个 40 字以内、包含文字或数字的名字。',
  CHARACTER_CARD_NOT_FOUND: '人物卡片不存在。',
  CHARACTER_LINK_INVALID: '请选择两张当前进度里已经记下的人物卡片，并写上关系。',

  SOURCE_NOT_FOUND: '书源不存在或未启用',
  SOURCE_NOT_SEARCHABLE: '该书源不支持关键词搜索',
  UNSUPPORTED_SOURCE_URL: '不支持该网址对应的书源',
  SYNC_JOB_NOT_FOUND: '同步任务不存在',
  SYNC_JOB_NOT_RETRYABLE: '当前状态的同步任务不可重试',
  SYNC_BATCH_NOT_FOUND: '批量同步任务不存在',
  CATALOG_CRAWL_NOT_FOUND: '书库采集任务不存在',
} as const;

export type ErrorCode = keyof typeof ERROR_MESSAGES;

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }

  static of(status: number, code: ErrorCode, details?: unknown): AppError {
    if (details !== undefined) {
      return new AppError(status, code, ERROR_MESSAGES[code], details);
    }
    return new AppError(status, code, ERROR_MESSAGES[code]);
  }
}
