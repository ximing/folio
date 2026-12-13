import { has, register } from '@rabjs/react';
import { ThemeService } from '../theme/theme.service';
import { AppUpdateService } from './app-update.service';
import { AuthService } from './auth.service';
import { BookDetailService } from './book-detail.service';
import { DiscoverService } from './discover.service';
import { OfflineService } from './offline.service';
import { ShelfService } from './shelf.service';

export function registerMobileServices(): void {
  if (!has(ThemeService)) register(ThemeService);
  if (!has(AuthService)) register(AuthService);
  if (!has(AppUpdateService)) register(AppUpdateService);
  if (!has(OfflineService)) register(OfflineService);
  if (!has(ShelfService)) register(ShelfService);
  if (!has(BookDetailService)) register(BookDetailService);
  if (!has(DiscoverService)) register(DiscoverService);
}
