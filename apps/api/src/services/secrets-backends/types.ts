export interface SecretsBackend {
  readonly name: string;
  get(key: string): Promise<string | null>;
}
