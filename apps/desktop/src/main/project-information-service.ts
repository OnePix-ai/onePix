const ONEPIX_GITHUB_REPOSITORY_URL = "https://github.com/OnePix-ai/onePix";

export interface ExternalLinkOpener {
  openExternal(url: string): Promise<void>;
}

export class ProjectInformationService {
  readonly #opener: ExternalLinkOpener;

  constructor(opener: ExternalLinkOpener) {
    this.#opener = opener;
  }

  openRepository(): Promise<void> {
    return this.#opener.openExternal(ONEPIX_GITHUB_REPOSITORY_URL);
  }
}
