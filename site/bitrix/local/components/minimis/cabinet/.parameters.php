<?php
if (!defined('B_PROLOG_INCLUDED') || B_PROLOG_INCLUDED !== true) die();

$arComponentParameters = [
    'PARAMETERS' => [
        'PHONE' => ['PARENT' => 'BASE', 'NAME' => 'Телефон клиники', 'TYPE' => 'STRING', 'DEFAULT' => ''],
        'ADDRESS' => ['PARENT' => 'BASE', 'NAME' => 'Адрес клиники', 'TYPE' => 'STRING', 'DEFAULT' => ''],
        'API_URL' => ['PARENT' => 'BASE', 'NAME' => 'Адрес сервера МиниМис (пусто — демо-режим)', 'TYPE' => 'STRING', 'DEFAULT' => ''],
    ],
];
