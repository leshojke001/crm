<?php
namespace Opencart\System\Library\Extension\Andq;
/**
 * HTTP client for the andQ shop API (API key in the X-Api-Key header).
 */
class Client {
	private string $url;
	private string $key;
	private int $timeout;

	public function __construct(string $url, string $key, int $timeout = 20) {
		$this->url = rtrim($url, '/');
		$this->key = $key;
		$this->timeout = $timeout;
	}

	public function ping(): array {
		return $this->request('GET', '/shop/ping');
	}

	public function feed(int $page, int $limit = 1000): array {
		return $this->request('GET', '/shop/feed?page=' . $page . '&limit=' . $limit);
	}

	public function pushOrder(array $order): array {
		return $this->request('POST', '/shop/orders', $order);
	}

	/**
	 * @throws \RuntimeException with andQ's error code (e.g. shop_sku_unknown) or a transport error
	 */
	private function request(string $method, string $path, ?array $body = null): array {
		if (!$this->url || !$this->key) {
			throw new \RuntimeException('not_configured');
		}

		if (!function_exists('curl_init')) {
			throw new \RuntimeException('PHP curl extension is missing');
		}

		$curl = curl_init($this->url . '/api/v1' . $path);

		$headers = ['Accept: application/json', 'X-Api-Key: ' . $this->key];

		if ($body !== null) {
			$headers[] = 'Content-Type: application/json';
			curl_setopt($curl, CURLOPT_POSTFIELDS, json_encode($body, JSON_UNESCAPED_UNICODE));
		}

		curl_setopt_array($curl, [
			CURLOPT_CUSTOMREQUEST  => $method,
			CURLOPT_HTTPHEADER     => $headers,
			CURLOPT_RETURNTRANSFER => true,
			CURLOPT_CONNECTTIMEOUT => 5,
			CURLOPT_TIMEOUT        => $this->timeout,
			CURLOPT_USERAGENT      => 'andQ-OpenCart/1.0',
		]);

		$response = curl_exec($curl);
		$status = (int)curl_getinfo($curl, CURLINFO_HTTP_CODE);
		$error = curl_error($curl);

		curl_close($curl);

		if ($response === false) {
			throw new \RuntimeException('connection failed: ' . $error);
		}

		$json = json_decode((string)$response, true);

		if ($status >= 400 || !is_array($json)) {
			$code = is_array($json) && isset($json['error']['code']) ? $json['error']['code'] : 'HTTP ' . $status;

			if (is_array($json) && !empty($json['error']['details']['skus'])) {
				$code .= ': ' . implode(', ', $json['error']['details']['skus']);
			}

			throw new \RuntimeException($code);
		}

		return $json;
	}
}
