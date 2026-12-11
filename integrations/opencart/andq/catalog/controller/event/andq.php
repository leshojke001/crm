<?php
namespace Opencart\Catalog\Controller\Extension\Andq\Event;
/**
 * Sends an order to andQ when it gets a status (trigger: catalog/model/checkout/order.addHistory/after).
 * A failure never breaks the checkout: it is stored and the cron job retries.
 */
class Andq extends \Opencart\System\Engine\Controller {
	public function order(string &$route, array &$args, mixed &$output): void {
		if (!$this->config->get('other_andq_status')) {
			return;
		}

		$order_id = (int)($args[0] ?? 0);
		$order_status_id = (int)($args[1] ?? 0);

		try {
			$sync = new \Opencart\System\Library\Extension\Andq\Sync($this->registry);

			if ($order_id && $sync->wanted($order_status_id)) {
				$sync->order($order_id, 8);
			}
		} catch (\Throwable $e) {
			$this->log->write('andQ: ' . $e->getMessage());
		}
	}
}
