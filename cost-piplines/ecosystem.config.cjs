module.exports = {
  apps: [
    {
      name: 'cost-dashboard',
      script: 'node_modules/tsx/dist/cli.mjs',
      args: 'src/server/index.ts',
      cwd: __dirname,
      autorestart: true,
      watch: false,
      max_memory_restart: '1G',
      time: true,
      out_file: 'logs/cost-dashboard-out.log',
      error_file: 'logs/cost-dashboard-error.log',
      env: {
        NODE_ENV: 'production',
        PORT: 3001,
        ALERT_DELIVERY_MODE: 'review',
      },
    },
    {
      name: 'daily-data-refresh',
      script: 'node_modules/tsx/dist/cli.mjs',
      args: 'src/seed_all.ts --continue-on-error',
      cwd: __dirname,
      autorestart: false,
      cron_restart: '0 6 * * *', // Runs every day at 6:00 AM (server local time)
      watch: false,
      time: true,
      out_file: 'logs/cron-data-refresh-out.log',
      error_file: 'logs/cron-data-refresh-error.log',
      env: {
        NODE_ENV: 'production',
      },
    },
    {
      name: 'daily-cost-report-email',
      script: 'node_modules/tsx/dist/cli.mjs',
      args: 'src/cron_manager_report.ts',
      cwd: __dirname,
      autorestart: false,
      cron_restart: '0 9 * * *', // Runs every day at 9:00 AM (server local time)
      watch: false,
      time: true,
      out_file: 'logs/cron-manager-report-out.log',
      error_file: 'logs/cron-manager-report-error.log',
      env: {
        NODE_ENV: 'production',
        ALERT_DELIVERY_MODE: 'review',
      },
    },
    {
      name: 'daily-budget-emails',
      script: 'node_modules/tsx/dist/cli.mjs',
      args: 'src/send_daily_budget_emails.ts --thresholds',
      cwd: __dirname,
      autorestart: false,
      cron_restart: '15 9 * * *', // Runs every day at 9:15 AM (server local time)
      watch: false,
      time: true,
      out_file: 'logs/cron-budget-emails-out.log',
      error_file: 'logs/cron-budget-emails-error.log',
      env: {
        NODE_ENV: 'production',
        ALERT_DELIVERY_MODE: 'review',
      },
    },
    {
      name: 'azure-daily-cost-burst-alerts',
      script: 'node_modules/tsx/dist/cli.mjs',
      args: 'src/send_azure_daily_burst_alerts.ts',
      cwd: __dirname,
      autorestart: false,
      cron_restart: '30 9 * * *', // Runs every day at 9:30 AM (server local time)
      watch: false,
      time: true,
      out_file: 'logs/cron-burst-alerts-out.log',
      error_file: 'logs/cron-burst-alerts-error.log',
      env: {
        NODE_ENV: 'production',
        ALERT_DELIVERY_MODE: 'review',
      },
    },
    {
      name: 'daily-alert-review-digest',
      script: 'node_modules/tsx/dist/cli.mjs',
      args: 'src/send_alert_review_digest.ts',
      cwd: __dirname,
      autorestart: false,
      cron_restart: '45 9 * * *', // Runs every day at 9:45 AM (server local time)
      watch: false,
      time: true,
      out_file: 'logs/cron-alert-review-out.log',
      error_file: 'logs/cron-alert-review-error.log',
      env: {
        NODE_ENV: 'production',
        ALERT_DELIVERY_MODE: 'review',
      },
    },
    {
      name: 'daily-ops-log-digest',
      script: 'node_modules/tsx/dist/cli.mjs',
      args: 'src/send_daily_log_digest.ts',
      cwd: __dirname,
      autorestart: false,
      cron_restart: '0 10 * * *', // Runs every day at 10:00 AM (server local time)
      watch: false,
      time: true,
      out_file: 'logs/cron-log-digest-out.log',
      error_file: 'logs/cron-log-digest-error.log',
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
