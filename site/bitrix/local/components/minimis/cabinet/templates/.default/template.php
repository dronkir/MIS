<?php
if (!defined('B_PROLOG_INCLUDED') || B_PROLOG_INCLUDED !== true) die();

$phone = htmlspecialcharsbx($arResult['PHONE']);
$script = $templateFolder . '/app/cabinet.js';
// Версия в адресе: после обновления файлов браузер не возьмёт старые из кэша.
$version = (int)@filemtime($_SERVER['DOCUMENT_ROOT'] . $script);
?>
<div data-minimis-cabinet data-phone="<?= $phone ?>" data-address="<?= htmlspecialcharsbx($arResult['ADDRESS']) ?>" data-api="<?= htmlspecialcharsbx($arResult['API_URL']) ?>">
    <p>Кабинет загружается. Если он не открылся, <?= $phone !== '' ? 'позвоните, и мы вас запишем: ' . $phone : 'позвоните в клинику, и мы вас запишем' ?>.</p>
</div>
<script src="<?= htmlspecialcharsbx($script) ?>?v=<?= $version ?>" defer data-skip-moving="true"></script>
