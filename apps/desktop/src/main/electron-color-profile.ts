interface ElectronColorProfileApplication {
  readonly commandLine: {
    getSwitchValue(name: string): string;
  };
  exit(exitCode?: number): void;
  relaunch(options: { args: string[] }): void;
}

export function applyDeterministicElectronColorProfile(
  application: ElectronColorProfileApplication,
  argv: readonly string[],
): boolean {
  const switchName = "force-color-profile";
  const switchValue = "srgb";
  if (application.commandLine.getSwitchValue(switchName) === switchValue) {
    return true;
  }

  const switchPrefix = `--${switchName}`;
  const applicationArguments = argv
    .slice(1)
    .filter(
      (argument) =>
        argument.toLowerCase() !== switchPrefix &&
        !argument.toLowerCase().startsWith(`${switchPrefix}=`),
    );
  application.relaunch({
    args: [`${switchPrefix}=${switchValue}`, ...applicationArguments],
  });
  application.exit(0);
  return false;
}
