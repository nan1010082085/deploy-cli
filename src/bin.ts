const argv = process.argv.slice(2);

if (argv.length === 0 || argv[0] === 'tui') {
  await import('./main');
} else {
  const cli = await import('./cli/index');
  process.exitCode = await cli.main(argv);
}

export {};
