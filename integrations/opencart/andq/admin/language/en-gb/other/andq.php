<?php
// Heading
$_['heading_title']    = 'andQ CRM';

// Text
$_['text_extension']   = 'Extensions';
$_['text_success']     = 'Success: andQ settings saved!';
$_['text_edit']        = 'andQ connection';
$_['text_connected']   = 'Connected to andQ: %s';
$_['text_synced']      = 'Done. Products matched: %s, changed: %s, not in the shop: %s. Orders sent: %s, failed: %s.';
$_['text_sync']        = 'What to synchronize';
$_['text_orders']      = 'Orders sent to andQ';
$_['text_never']       = 'never';
$_['text_sent']        = 'Sent';
$_['text_error']       = 'Error';
$_['text_help']        = 'In andQ open Settings → Integrations, connect a shop and copy its address and API key here. Products are matched by SKU (or by model when SKU is empty). Prices in andQ include VAT: use products without a tax class, otherwise the tax is added twice.';
$_['text_cron']        = 'Prices and stock are updated every hour by the OpenCart cron job. Make sure your server calls %s at least hourly (System → Maintenance → Cron Jobs).';

// Entry
$_['entry_url']        = 'andQ address';
$_['entry_key']        = 'API key';
$_['entry_status']     = 'Status';
$_['entry_price']      = 'Prices from andQ';
$_['entry_stock']      = 'Quantities from andQ (free stock)';
$_['entry_order_status'] = 'Send orders with status';
$_['entry_synced_at']  = 'Last sync';

// Help
$_['help_order_status'] = 'Nothing selected: an order is sent as soon as it gets any status.';

// Column
$_['column_order']     = 'Order';
$_['column_status']    = 'Status';
$_['column_andq']      = 'andQ order';
$_['column_date']      = 'Date';

// Button
$_['button_test']      = 'Test connection';
$_['button_sync']      = 'Sync now';

// Error
$_['error_permission'] = 'Warning: You do not have permission to modify andQ settings!';
$_['error_url']        = 'Enter the andQ address, e.g. https://app.andq.example';
$_['error_key']        = 'Paste the API key from andQ (it starts with andq_).';
$_['error_connection'] = 'andQ error: %s';
