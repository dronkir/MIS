<?php
require $_SERVER['DOCUMENT_ROOT'] . '/bitrix/header.php';
$APPLICATION->SetTitle('Личный кабинет');
$APPLICATION->SetPageProperty('robots', 'noindex, nofollow');

$APPLICATION->IncludeComponent('minimis:cabinet', '', [
    'PHONE' => '',
    'ADDRESS' => '',
]);

require $_SERVER['DOCUMENT_ROOT'] . '/bitrix/footer.php';
