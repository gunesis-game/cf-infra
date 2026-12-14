import type { AppList } from './app-list.ts';
import type { InstalledApp } from './installed-app.ts';
import type { ListedApp } from './listed-app.ts';
import type { SignIn } from './sign-in.ts';

export interface LauncherBackend {
  readonly registrySignIn?: SignIn;
  readonly installer: {
    install(app: ListedApp): Promise<InstalledApp>;
    clean(apps: ListedApp[]): void | Promise<void>;
    refresh?(): void;
  };
  ready(): Promise<boolean>;
  update(list: AppList): Promise<string | undefined>;
  started?(): void;
  restart?(program: string): void;
  cleanRuntime?(node: AppList['node']): void;
}
