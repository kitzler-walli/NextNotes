<?php

declare(strict_types=1);

namespace OCA\NextNotes\Db;

use JsonSerializable;
use OCP\AppFramework\Db\Entity;

/**
 * @method int getFileid()
 * @method void setFileid(int $fileid)
 * @method string getUserId()
 * @method void setUserId(string $userId)
 * @method string|null getTitle()
 * @method void setTitle(?string $title)
 * @method string|null getExcerpt()
 * @method void setExcerpt(?string $excerpt)
 * @method bool getPinned()
 * @method void setPinned(bool $pinned)
 * @method string|null getColor()
 * @method void setColor(?string $color)
 * @method string getFolder()
 * @method void setFolder(string $folder)
 * @method bool getHasCollab()
 * @method void setHasCollab(bool $hasCollab)
 * @method int getSortOrder()
 * @method void setSortOrder(int $sortOrder)
 * @method int getUpdatedAt()
 * @method void setUpdatedAt(int $updatedAt)
 * @method int getIndexedAt()
 * @method void setIndexedAt(int $indexedAt)
 */
class Note extends Entity implements JsonSerializable {
	protected $fileid;
	protected $userId;
	protected $title;
	protected $excerpt;
	protected $pinned;
	protected $color;
	protected $folder;
	protected $hasCollab;
	protected $sortOrder;
	protected $updatedAt;
	protected $indexedAt;

	public function __construct() {
		$this->addType('fileid', 'integer');
		$this->addType('pinned', 'boolean');
		$this->addType('hasCollab', 'boolean');
		$this->addType('sortOrder', 'integer');
		$this->addType('updatedAt', 'integer');
		$this->addType('indexedAt', 'integer');
	}

	public function jsonSerialize(): array {
		return [
			'id' => $this->getId(),
			'fileId' => $this->getFileid(),
			'title' => $this->getTitle(),
			'excerpt' => $this->getExcerpt(),
			'pinned' => $this->getPinned(),
			'color' => $this->getColor(),
			'folder' => $this->getFolder(),
			'hasCollab' => $this->getHasCollab(),
			'sortOrder' => $this->getSortOrder(),
			'updatedAt' => $this->getUpdatedAt(),
		];
	}
}
