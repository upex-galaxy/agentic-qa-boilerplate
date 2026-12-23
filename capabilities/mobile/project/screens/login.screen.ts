import type { ScreenOptions } from '../../core/screen-base.ts';
import { atc } from '@utils/decorators';
import { ScreenBase } from '../../core/screen-base.ts';

export interface LoginCredentials {
  email: string
  password: string
}

/** Generic login and check-in screens: the ids follow the locator contract (kebab-case accessibility ids). */
export class LoginScreen extends ScreenBase {
  constructor(options: ScreenOptions) {
    super(options);
  }

  @atc('PROJ-301')
  async loginSuccessfully(credentials: LoginCredentials): Promise<void> {
    await this.fill('login-email-input', credentials.email);
    await this.fillSecret('login-password-input', credentials.password);
    await this.tap('login-submit-button');
    await this.expectVisible('home-header');
  }

  @atc('PROJ-302')
  async checkInToEvent(eventName: string): Promise<void> {
    await this.tap('check-in-button');
    await this.expectText('check-in-event-name', eventName);
    await this.expectVisible(this.byPlatform({ android: 'check-in-success-toast', ios: 'check-in-success-toast' }));
  }
}
