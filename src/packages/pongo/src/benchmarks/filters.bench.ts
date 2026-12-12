import { runFilterBenchmarks } from './filters';
import { parseBenchmarkDrivers } from './helpers';

await runFilterBenchmarks(parseBenchmarkDrivers(['postgresql', 'sqlite']));
