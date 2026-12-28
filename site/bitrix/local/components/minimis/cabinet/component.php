<?php
if (!defined('B_PROLOG_INCLUDED') || B_PROLOG_INCLUDED !== true) die();

$arResult['PHONE'] = trim((string)($arParams['PHONE'] ?? ''));
$arResult['ADDRESS'] = trim((string)($arParams['ADDRESS'] ?? ''));

$arResult['API_URL'] = rtrim(trim((string)($arParams['API_URL'] ?? '')), '/');

$this->IncludeComponentTemplate();
