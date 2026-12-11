<?php
namespace Opencart\Admin\Controller\Extension\Andq\Other;
/**
 * andQ settings page: connection, what to synchronize, buttons to test and to sync now.
 */
class Andq extends \Opencart\System\Engine\Controller {
	private const ROUTE = 'extension/andq/other/andq';

	public function index(): void {
		$this->load->language(self::ROUTE);

		$this->document->setTitle($this->language->get('heading_title'));

		$token = 'user_token=' . $this->session->data['user_token'];

		$data['breadcrumbs'] = [
			['text' => $this->language->get('text_home'), 'href' => $this->url->link('common/dashboard', $token)],
			['text' => $this->language->get('text_extension'), 'href' => $this->url->link('marketplace/extension', $token . '&type=other')],
			['text' => $this->language->get('heading_title'), 'href' => $this->url->link(self::ROUTE, $token)],
		];

		$data['save'] = $this->url->link(self::ROUTE . '.save', $token);
		$data['test'] = $this->url->link(self::ROUTE . '.test', $token);
		$data['sync'] = $this->url->link(self::ROUTE . '.sync', $token);
		$data['back'] = $this->url->link('marketplace/extension', $token . '&type=other');

		foreach (['url', 'key', 'status', 'sync_price', 'sync_stock', 'synced_at'] as $field) {
			$data['other_andq_' . $field] = $this->config->get('other_andq_' . $field);
		}

		$data['other_andq_order_status'] = (array)$this->config->get('other_andq_order_status');

		$this->load->model('localisation/order_status');

		$data['order_statuses'] = $this->model_localisation_order_status->getOrderStatuses();

		$data['cron'] = HTTP_CATALOG . 'index.php?route=cron/cron';

		// last orders and what happened to them
		$data['orders'] = [];

		$query = $this->db->query("SELECT * FROM `" . DB_PREFIX . "andq_order` ORDER BY `date_modified` DESC LIMIT 10");

		foreach ($query->rows as $row) {
			$data['orders'][] = [
				'order_id'      => $row['order_id'],
				'status'        => $row['status'],
				'andq_number'   => $row['andq_number'],
				'error'         => $row['error'],
				'date_modified' => $row['date_modified'],
				'href'          => $this->url->link('sale/order.info', $token . '&order_id=' . $row['order_id']),
			];
		}

		$data['header'] = $this->load->controller('common/header');
		$data['column_left'] = $this->load->controller('common/column_left');
		$data['footer'] = $this->load->controller('common/footer');

		$this->response->setOutput($this->load->view(self::ROUTE, $data));
	}

	public function save(): void {
		$this->load->language(self::ROUTE);

		$json = [];

		if (!$this->user->hasPermission('modify', self::ROUTE)) {
			$json['error']['warning'] = $this->language->get('error_permission');
		}

		$post = $this->request->post + ['other_andq_url' => '', 'other_andq_key' => ''];

		if (!preg_match('~^https?://[^\s]+$~i', trim($post['other_andq_url']))) {
			$json['error']['url'] = $this->language->get('error_url');
		}

		if (!preg_match('~^andq_[A-Za-z0-9_-]{20,}$~', trim($post['other_andq_key']))) {
			$json['error']['key'] = $this->language->get('error_key');
		}

		if (!$json) {
			$this->load->model('setting/setting');

			$current = $this->model_setting_setting->getSetting('other_andq');

			$settings = [
				'other_andq_status'       => (int)!empty($post['other_andq_status']),
				'other_andq_url'          => rtrim(trim($post['other_andq_url']), '/'),
				'other_andq_key'          => trim($post['other_andq_key']),
				'other_andq_sync_price'   => (int)!empty($post['other_andq_sync_price']),
				'other_andq_sync_stock'   => (int)!empty($post['other_andq_sync_stock']),
				'other_andq_order_status' => array_map('intval', (array)($post['other_andq_order_status'] ?? [])),
				'other_andq_since'        => $current['other_andq_since'] ?? date('Y-m-d H:i:s'),
				'other_andq_synced_at'    => $current['other_andq_synced_at'] ?? '',
			];

			$this->model_setting_setting->editSetting('other_andq', $settings);

			$json['success'] = $this->language->get('text_success');
		}

		$this->response->addHeader('Content-Type: application/json');
		$this->response->setOutput(json_encode($json));
	}

	/** Checks the saved URL and key. */
	public function test(): void {
		$this->load->language(self::ROUTE);

		$json = [];

		try {
			$result = $this->worker()->client()->ping();

			$json['success'] = sprintf($this->language->get('text_connected'), htmlspecialchars((string)$result['integration']['name']));
		} catch (\Throwable $e) {
			$json['error'] = sprintf($this->language->get('error_connection'), htmlspecialchars($e->getMessage()));
		}

		$this->response->addHeader('Content-Type: application/json');
		$this->response->setOutput(json_encode($json));
	}

	/** Prices and stock now, then any orders that have not reached andQ. */
	public function sync(): void {
		$this->load->language(self::ROUTE);

		$json = [];

		if (!$this->user->hasPermission('modify', self::ROUTE)) {
			$json['error'] = $this->language->get('error_permission');
		} else {
			try {
				$products = $this->worker()->products();
				$orders = $this->worker()->pending();

				$json['success'] = sprintf($this->language->get('text_synced'), $products['matched'], $products['updated'], $products['missing'], $orders['sent'], $orders['failed']);
			} catch (\Throwable $e) {
				$json['error'] = sprintf($this->language->get('error_connection'), htmlspecialchars($e->getMessage()));
			}
		}

		$this->response->addHeader('Content-Type: application/json');
		$this->response->setOutput(json_encode($json));
	}

	public function install(): void {
		if (!$this->user->hasPermission('modify', 'extension/other')) {
			return;
		}

		$this->db->query("CREATE TABLE IF NOT EXISTS `" . DB_PREFIX . "andq_order` (
			`order_id` int(11) NOT NULL,
			`status` varchar(10) NOT NULL,
			`andq_order_id` varchar(36) NOT NULL DEFAULT '',
			`andq_number` int(11) NOT NULL DEFAULT '0',
			`error` varchar(500) NOT NULL DEFAULT '',
			`date_modified` datetime NOT NULL,
			PRIMARY KEY (`order_id`)
		) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci");

		$this->load->model('setting/event');

		$this->model_setting_event->deleteEventByCode('andq_order');
		$this->model_setting_event->addEvent([
			'code'        => 'andq_order',
			'description' => 'andQ: send new orders to andQ',
			'trigger'     => 'catalog/model/checkout/order.addHistory/after',
			'action'      => 'extension/andq/event/andq.order',
			'status'      => true,
			'sort_order'  => 0,
		]);

		$this->load->model('setting/cron');

		$this->model_setting_cron->deleteCronByCode('andq');
		$this->model_setting_cron->addCron('andq', 'andQ: prices and stock from andQ, retry unsent orders', 'hour', 'extension/andq/cron/andq', true);

		$this->load->model('setting/setting');

		$this->model_setting_setting->editSetting('other_andq', [
			'other_andq_status'       => 0,
			'other_andq_url'          => '',
			'other_andq_key'          => '',
			'other_andq_sync_price'   => 1,
			'other_andq_sync_stock'   => 1,
			'other_andq_order_status' => [],
			'other_andq_since'        => date('Y-m-d H:i:s'),
			'other_andq_synced_at'    => '',
		]);
	}

	public function uninstall(): void {
		if (!$this->user->hasPermission('modify', 'extension/other')) {
			return;
		}

		$this->load->model('setting/event');
		$this->model_setting_event->deleteEventByCode('andq_order');

		$this->load->model('setting/cron');
		$this->model_setting_cron->deleteCronByCode('andq');

		$this->load->model('setting/setting');
		$this->model_setting_setting->deleteSetting('other_andq');

		$this->db->query("DROP TABLE IF EXISTS `" . DB_PREFIX . "andq_order`");
	}

	private function worker(): \Opencart\System\Library\Extension\Andq\Sync {
		return new \Opencart\System\Library\Extension\Andq\Sync($this->registry);
	}
}
