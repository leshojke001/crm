<?php
namespace Opencart\Catalog\Controller\Extension\Andq\Cron;
/**
 * Hourly job: prices and stock from andQ, then orders that could not be sent before.
 * Called only by cron/cron with its arguments (like the core cron jobs), not directly from a URL.
 */
class Andq extends \Opencart\System\Engine\Controller {
	public function index(int $cron_id, string $code, string $cycle, string $date_added, string $date_modified): void {
		if (!$this->config->get('other_andq_status')) {
			return;
		}

		$sync = new \Opencart\System\Library\Extension\Andq\Sync($this->registry);

		try {
			$sync->products();
		} catch (\Throwable $e) {
			$this->log->write('andQ sync: ' . $e->getMessage());
		}

		try {
			$sync->pending();
		} catch (\Throwable $e) {
			$this->log->write('andQ orders: ' . $e->getMessage());
		}
	}
}
