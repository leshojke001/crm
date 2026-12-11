<?php
namespace Opencart\System\Library\Extension\Andq;
/**
 * The work shared by the admin page, the event and the cron job:
 * update product prices and quantities from andQ, and send new orders to andQ.
 */
class Sync {
	private \Opencart\System\Engine\Registry $registry;
	private $db;
	private $config;

	public function __construct(\Opencart\System\Engine\Registry $registry) {
		$this->registry = $registry;
		$this->db = $registry->get('db');
		$this->config = $registry->get('config');
	}

	public function client(int $timeout = 20): Client {
		return new Client((string)$this->config->get('other_andq_url'), (string)$this->config->get('other_andq_key'), $timeout);
	}

	/**
	 * Matches andQ SKUs with product SKU, or with the model when the SKU field is empty.
	 *
	 * @return array{matched: int, updated: int, skipped: int, missing: int}
	 */
	public function products(): array {
		$stats = ['matched' => 0, 'updated' => 0, 'skipped' => 0, 'missing' => 0];

		$sync_price = (bool)$this->config->get('other_andq_sync_price');
		$sync_stock = (bool)$this->config->get('other_andq_sync_stock');

		// shop products by SKU (or model)
		$index = [];

		$query = $this->db->query("SELECT `product_id`, `sku`, `model`, `price`, `quantity` FROM `" . DB_PREFIX . "product`");

		foreach ($query->rows as $row) {
			$code = mb_strtolower(trim($row['sku'] !== '' ? $row['sku'] : $row['model']));

			if ($code !== '') {
				$index[$code][] = $row;
			}
		}

		// currency rates relative to the shop's default currency
		$rates = [];

		$query = $this->db->query("SELECT `code`, `value` FROM `" . DB_PREFIX . "currency` WHERE `value` > 0");

		foreach ($query->rows as $row) {
			$rates[$row['code']] = (float)$row['value'];
		}

		$page = 1;

		do {
			$feed = $this->client()->feed($page, 1000);

			foreach ($feed['items'] as $item) {
				$code = mb_strtolower(trim($item['sku']));

				if (!isset($index[$code])) {
					$stats['missing']++;

					continue;
				}

				$set = [];

				if ($sync_price) {
					if (!isset($rates[$item['currency']])) {
						$stats['skipped']++;

						continue;
					}

					$set['price'] = round((float)$item['price'] / $rates[$item['currency']], 4);
				}

				if ($sync_stock && $item['stock'] !== null) {
					$set['quantity'] = (int)floor((float)$item['stock']);
				}

				foreach ($index[$code] as $product) {
					$stats['matched']++;

					$changes = [];

					foreach ($set as $field => $value) {
						if ((float)$product[$field] != (float)$value) {
							$changes[] = "`" . $field . "` = '" . ($field == 'price' ? (float)$value : (int)$value) . "'";
						}
					}

					if ($changes) {
						$this->db->query("UPDATE `" . DB_PREFIX . "product` SET " . implode(', ', $changes) . ", `date_modified` = NOW() WHERE `product_id` = '" . (int)$product['product_id'] . "'");

						$stats['updated']++;
					}
				}
			}

			$page++;
		} while (($page - 1) * (int)$feed['limit'] < (int)$feed['total'] && $page <= 1000);

		$this->db->query("UPDATE `" . DB_PREFIX . "setting` SET `value` = '" . $this->db->escape(date('Y-m-d H:i:s')) . "' WHERE `key` = 'other_andq_synced_at' AND `store_id` = '0'");

		return $stats;
	}

	/** True when an order in this status should go to andQ. */
	public function wanted(int $order_status_id): bool {
		if ($order_status_id <= 0) {
			return false;
		}

		$statuses = (array)$this->config->get('other_andq_order_status');

		return !$statuses || in_array($order_status_id, array_map('intval', $statuses));
	}

	/** Sends one order unless it was sent before. Errors are stored and retried by the cron job. */
	public function order(int $order_id, int $timeout = 20): bool {
		$sent = $this->db->query("SELECT `status` FROM `" . DB_PREFIX . "andq_order` WHERE `order_id` = '" . (int)$order_id . "'");

		if ($sent->num_rows && $sent->row['status'] == 'sent') {
			return true;
		}

		try {
			$result = $this->client($timeout)->pushOrder($this->payload($order_id));

			$this->db->query("REPLACE INTO `" . DB_PREFIX . "andq_order` SET `order_id` = '" . (int)$order_id . "', `status` = 'sent', `andq_order_id` = '" . $this->db->escape((string)$result['orderId']) . "', `andq_number` = '" . (int)$result['number'] . "', `error` = '', `date_modified` = NOW()");

			return true;
		} catch (\Throwable $e) {
			$this->db->query("REPLACE INTO `" . DB_PREFIX . "andq_order` SET `order_id` = '" . (int)$order_id . "', `status` = 'error', `andq_order_id` = '', `andq_number` = '0', `error` = '" . $this->db->escape(mb_substr($e->getMessage(), 0, 500)) . "', `date_modified` = NOW()");

			return false;
		}
	}

	/**
	 * Orders placed since the extension was installed that are not in andQ yet.
	 *
	 * @return array{sent: int, failed: int}
	 */
	public function pending(int $limit = 50): array {
		$stats = ['sent' => 0, 'failed' => 0];

		$since = (string)$this->config->get('other_andq_since');

		$query = $this->db->query("SELECT `o`.`order_id`, `o`.`order_status_id` FROM `" . DB_PREFIX . "order` `o` LEFT JOIN `" . DB_PREFIX . "andq_order` `a` ON (`a`.`order_id` = `o`.`order_id`) WHERE `o`.`order_status_id` > '0' AND (`a`.`status` IS NULL OR `a`.`status` = 'error')" . ($since ? " AND `o`.`date_added` >= '" . $this->db->escape($since) . "'" : "") . " ORDER BY `o`.`order_id` ASC LIMIT " . (int)$limit);

		foreach ($query->rows as $row) {
			if (!$this->wanted((int)$row['order_status_id'])) {
				continue;
			}

			if ($this->order((int)$row['order_id'])) {
				$stats['sent']++;
			} else {
				$stats['failed']++;
			}
		}

		return $stats;
	}

	/** The order as andQ expects it: unit prices with tax, in the shop's default currency. */
	private function payload(int $order_id): array {
		$order = $this->db->query("SELECT * FROM `" . DB_PREFIX . "order` WHERE `order_id` = '" . (int)$order_id . "'")->row;

		if (!$order) {
			throw new \RuntimeException('order not found');
		}

		$items = [];

		$products = $this->db->query("SELECT `op`.*, `p`.`sku` AS `product_sku`, `p`.`model` AS `product_model` FROM `" . DB_PREFIX . "order_product` `op` LEFT JOIN `" . DB_PREFIX . "product` `p` ON (`p`.`product_id` = `op`.`product_id`) WHERE `op`.`order_id` = '" . (int)$order_id . "'");

		foreach ($products->rows as $product) {
			$sku = trim((string)($product['product_sku'] ?? ''));

			if ($sku === '') {
				$sku = trim((string)($product['product_model'] ?? $product['model']));
			}

			$items[] = [
				'sku'       => $sku,
				'name'      => $product['name'],
				'qty'       => (float)$product['quantity'],
				'unitPrice' => round((float)$product['price'] + (float)$product['tax'], 2),
			];
		}

		$notes = [];

		$payment = json_decode((string)$order['payment_method'], true);

		if (!empty($payment['name'])) {
			$notes[] = 'Payment: ' . $payment['name'];
		}

		$totals = $this->db->query("SELECT `title`, `value` FROM `" . DB_PREFIX . "order_total` WHERE `order_id` = '" . (int)$order_id . "' AND `code` = 'shipping'");

		foreach ($totals->rows as $total) {
			$notes[] = $total['title'] . ': ' . round((float)$total['value'], 2) . ' ' . $this->config->get('config_currency');
		}

		if (trim((string)$order['comment']) !== '') {
			$notes[] = trim((string)$order['comment']);
		}

		$address = array_filter([
			$order['shipping_postcode'], $order['shipping_country'], $order['shipping_zone'], $order['shipping_city'],
			$order['shipping_address_1'], $order['shipping_address_2'],
		], fn($v) => trim((string)$v) !== '');

		return [
			'externalId'      => (string)$order['order_id'],
			'number'          => (string)$order['order_id'],
			'currency'        => (string)$this->config->get('config_currency'),
			'customer'        => [
				'firstName' => mb_substr((string)$order['firstname'], 0, 100),
				'lastName'  => mb_substr((string)$order['lastname'], 0, 100),
				'email'     => (string)$order['email'],
				'phone'     => mb_substr((string)$order['telephone'], 0, 40),
			],
			'deliveryAddress' => mb_substr(implode(', ', $address), 0, 500),
			'comment'         => mb_substr(implode("\n", $notes), 0, 2000),
			'items'           => $items,
		];
	}
}
