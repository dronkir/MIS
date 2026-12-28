<?php
require $_SERVER['DOCUMENT_ROOT'] . '/bitrix/header.php';
$APPLICATION->SetTitle('Личный кабинет');

$APPLICATION->IncludeComponent('minimis:cabinet', '', [
    'PHONE' => '',
    'ADDRESS' => '',
    // Адрес сервера МиниМис, например https://api.example.ru. Пусто — демо-режим.
    'API_URL' => '',
]);

require $_SERVER['DOCUMENT_ROOT'] . '/bitrix/footer.php';
