import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const hooks = readFileSync('src/hooks.server.js', 'utf8');
const dashboard = readFileSync('monitoring/grafana/dashboards/dgst-overview.json', 'utf8');
const alertRules = readFileSync('monitoring/grafana/provisioning/alerting/rules.yml', 'utf8');

describe('HTTP slow response thresholds', () => {
  it('logs page 4xx responses as warnings and keeps 5xx responses as errors', () => {
    expect(hooks).toContain(
      'const log = status >= 500 ? logger.error.bind(logger) : logger.warn.bind(logger);'
    );
  });

  it('logs responses from 500ms as warnings and responses from 2s as errors', () => {
    expect(hooks).toContain('const HTTP_SLOW_WARN_THRESHOLD_MS = 500;');
    expect(hooks).toContain('const HTTP_SLOW_CRITICAL_THRESHOLD_MS = 2000;');
    expect(hooks).toMatch(
      /executionTime >= HTTP_SLOW_CRITICAL_THRESHOLD_MS[\s\S]*?logger\.error\([\s\S]*?slow_tier: 'critical'/
    );
    expect(hooks).toMatch(
      /executionTime >= HTTP_SLOW_WARN_THRESHOLD_MS[\s\S]*?logger\.warn\([\s\S]*?slow_tier: 'warn'/
    );
  });

  it('marks comment requests that carry a file so they are not counted as ordinary requests', () => {
    const comment = readFileSync(
      'src/routes/board/[boardId=boardId]/[[pageNo=integer]]/[articleId]/comment/+server.js',
      'utf8'
    );
    expect(hooks).toContain('...(event.locals.fileUpload && { file_upload: true })');
    expect(comment.match(/image\.size > 0\) \{\s+locals\.fileUpload = true;/g)).toHaveLength(2);
  });

  it('sends the server processing time to browsers on HTML responses', () => {
    expect(hooks).toContain("headers.append('Server-Timing', `app;dur=${executionTime}`);");
  });

  it('shows the same thresholds in Grafana', () => {
    expect(dashboard).toContain('"legendFormat": "slow ≥500ms"');
    expect(dashboard).toContain('"legendFormat": "slow ≥2s"');
    expect(dashboard).not.toContain('"legendFormat": "slow >100ms"');
    expect(alertRules).toMatch(
      /uid: dgst-p95-slow[\s\S]*?labels:\s+severity: critical\s+service: dgst/
    );
    expect(alertRules).toMatch(
      /uid: dgst-slow-critical[\s\S]*?labels:\s+severity: critical\s+service: dgst/
    );
  });
});
